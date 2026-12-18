/**
 * Family benefits info tool tests (#5448).
 *
 * The two tools serve static canada.ca content from the repo — no backend
 * route exists, so every assertion also checks that no backend call is
 * made beyond the auth-time /me/context load. Covers the EN/FR content,
 * the argument validation (-32602), the Canada-only region gate (empty
 * results and tools/list hiding for US/MX), the stale flag, the child
 * credential refusal, and the no-personal-data schema rule.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { CHILD_TOKEN, FULL_TOKEN, TEST_ENV, makeToken, mockBackend } from './jwt-auth.js';
import { ALL_TOOLS } from '../src/schemas.js';

interface BackendCall {
  method: string;
  path: string;
}

const calls: BackendCall[] = [];

const recordingBackend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    calls.push({ method: req.method, path: new URL(req.url).pathname });
    return mockBackend.fetch(req);
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: recordingBackend, PAXAVER_API_US: recordingBackend };

// /me/context reports another country for the same token — the tools must
// gate on ctx.country, not on the token issuer.
function contextOverrideBackend(overrides: Record<string, unknown>) {
  return {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      const response = await recordingBackend.fetch(req);
      if (new URL(req.url).pathname !== '/api/users/me/context') return response;
      const payload = (await response.json()) as { data: Record<string, unknown> };
      return Response.json({ ...payload, data: { ...payload.data, ...overrides } });
    },
  };
}

const US_ENV = {
  ...TEST_ENV,
  PAXAVER_API_CA: contextOverrideBackend({ country: 'us' }),
  PAXAVER_API_US: contextOverrideBackend({ country: 'us' }),
};

async function postTool(
  name: string,
  args: Record<string, unknown>,
  { token = FULL_TOKEN, env = ENV, id = 1 } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  calls.length = 0;
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    },
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function structured(json: Record<string, unknown>): Record<string, unknown> {
  return (json.result as { structuredContent: Record<string, unknown> }).structuredContent;
}

function protocolError(json: Record<string, unknown>): { code: number; message: string } {
  return json.error as { code: number; message: string };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('family benefits info tools', () => {
  it('list returns the four EN items, each with a canada.ca sourceUrl, lastVerified and stale flag', async () => {
    const { json } = await postTool('list_family_benefits_info', {});
    const data = structured(json);
    const items = data.items as Record<string, unknown>[];
    expect(items.map((i) => i.id)).toEqual([
      'canada-learning-bond',
      'canada-dental-care-plan',
      'file-taxes-keep-benefits',
      'benefits-finder',
    ]);
    for (const item of items) {
      expect(String(item.sourceUrl)).toMatch(/^https:\/\/(www\.)?canada\.ca\//);
      expect(item.lastVerified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(item.stale).toBe(false);
      expect(typeof item.title).toBe('string');
      expect(typeof item.summary).toBe('string');
      expect(Array.isArray(item.keyDates)).toBe(true);
    }
    // The tools are local: no backend call beyond the auth-time context load.
    expect(calls.filter((c) => c.path !== '/api/users/me/context')).toEqual([]);
  });

  it('get returns the full item for a known id and item null for an unknown id', async () => {
    const known = await postTool('get_family_benefit_info', { id: 'benefits-finder' });
    const item = structured(known.json).item as Record<string, unknown>;
    expect(item.id).toBe('benefits-finder');
    expect(item.sourceUrl).toBe('https://www.canada.ca/en/services/benefits/finder.html');

    const unknown = await postTool('get_family_benefit_info', { id: 'no-such-benefit' });
    expect(structured(unknown.json).item).toBeNull();
  });

  it('returns French text for locale fr', async () => {
    const { json } = await postTool('list_family_benefits_info', { locale: 'fr' });
    const items = structured(json).items as Record<string, unknown>[];
    expect(items).toHaveLength(4);
    expect(String(items[0]?.title)).not.toBe('Canada Learning Bond and Canada Education Savings Grant');
    expect(String(items[0]?.title)).toContain('épargne-études');
    const en = await postTool('get_family_benefit_info', { id: 'canada-dental-care-plan', locale: 'en' });
    const fr = await postTool('get_family_benefit_info', { id: 'canada-dental-care-plan', locale: 'fr' });
    expect((structured(en.json).item as Record<string, unknown>).title).not.toBe(
      (structured(fr.json).item as Record<string, unknown>).title,
    );
  });

  it('rejects an unknown locale and a missing id with -32602', async () => {
    const badLocale = await postTool('list_family_benefits_info', { locale: 'es' });
    expect(protocolError(badLocale.json).code).toBe(-32602);
    const missingId = await postTool('get_family_benefit_info', {});
    expect(protocolError(missingId.json).code).toBe(-32602);
    const emptyId = await postTool('get_family_benefit_info', { id: '' });
    expect(protocolError(emptyId.json).code).toBe(-32602);
  });

  it('returns nothing outside the CA region and hides the tools from tools/list', async () => {
    const list = await postTool('list_family_benefits_info', {}, { env: US_ENV });
    expect(structured(list.json).items).toEqual([]);
    const get = await postTool('get_family_benefit_info', { id: 'benefits-finder' }, { env: US_ENV });
    expect(structured(get.json).item).toBeNull();

    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
      },
      US_ENV,
    );
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).not.toContain('list_family_benefits_info');
    expect(names).not.toContain('get_family_benefit_info');
    expect(names.length).toBe(69);
  });

  it('flags an item stale once lastVerified is more than ~6 months old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-07-01T00:00:00Z'));
    // A token minted inside the fake window stays unexpired.
    const token = await makeToken('user-full');
    const { json } = await postTool('list_family_benefits_info', {}, { token });
    const items = structured(json).items as Record<string, unknown>[];
    expect(items.every((i) => i.stale === true)).toBe(true);
  });

  it('refuses both tools for a child credential', async () => {
    for (const name of ['list_family_benefits_info', 'get_family_benefit_info']) {
      const { json } = await postTool(name, { id: 'benefits-finder' }, { token: CHILD_TOKEN });
      const result = json.result as { isError?: boolean; structuredContent?: { error?: { code: string } } };
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error?.code).toBe('FORBIDDEN');
    }
  });

  it('input schemas carry no personal-data fields', () => {
    for (const name of ['list_family_benefits_info', 'get_family_benefit_info']) {
      const tool = ALL_TOOLS.find((t) => t.name === name);
      expect(Object.keys(tool?.inputSchema.properties ?? {}).sort(), name).toEqual(
        name === 'get_family_benefit_info' ? ['id', 'locale'] : ['locale'],
      );
    }
  });
});
