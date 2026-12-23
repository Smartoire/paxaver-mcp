/**
 * Anonymous public toolset (#5450): initialize, tools/list and the five
 * PUBLIC_TOOLS work without a token in every environment; every other
 * method and every other tool still requires authentication. The public
 * tools read the regional backend's opt-in directory routes with no
 * Authorization header, or serve static content — never user data.
 */

import { describe, it, expect } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { TEST_ENV, TEST_TOKEN, FULL_TOKEN, makeToken, backendCalls, mockBackend } from './jwt-auth.js';
import { ALL_TOOLS } from '../src/schemas.js';
import { PUBLIC_TOOLS } from '../src/lib/policies.js';
import { PUBLIC_LOCALES } from '../src/content/public-info.js';

interface RecordedCall {
  method: string;
  path: string;
  authorization: string | null;
}

const publicCalls: RecordedCall[] = [];

const PUBLIC_SCHOOL = {
  slug: 'demo-elementary',
  name: 'Demo Elementary',
  city: 'Calgary',
  province: 'ab',
  country: 'ca',
  district: 'Calgary Board of Education',
  school_category: 'public',
  min_grade: 'K',
  max_grade: '6',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function publicBackend(): Fetcher {
  return {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      const url = new URL(req.url);
      publicCalls.push({
        method: req.method,
        path: `${url.pathname}${url.search}`,
        authorization: req.headers.get('Authorization'),
      });
      if (url.pathname === '/api/public/schools/search') {
        return json({ success: true, data: { schools: [PUBLIC_SCHOOL] } });
      }
      if (url.pathname === '/api/public/schools/demo-elementary/events') {
        return json({
          success: true,
          data: {
            events: [
              {
                id: 'evt-1',
                name: 'PAC meeting',
                eventDate: '2026-12-20',
                startsAt: '18:30',
                endsAt: '20:00',
                location: 'Gymnasium',
                isClosed: 0,
              },
            ],
          },
        });
      }
      if (url.pathname === '/api/public/schools/demo-elementary') {
        return json({
          success: true,
          data: {
            ...PUBLIC_SCHOOL,
            address: '1 School Road',
            postal_code: 'T2P 1A1',
            authority_id: 'CBE',
            timezone: 'America/Edmonton',
            website_url: 'https://example.edu',
            logo_url: null,
            is_active: 1,
          },
        });
      }
      if (url.pathname.startsWith('/api/public/schools/')) {
        return json({ success: false, error: { code: 'NOT_FOUND', message: '0X5457A003: School not found' } }, 404);
      }
      // Authenticated traffic (user context, revocation checks) keeps the
      // shared mock backend's answers.
      return mockBackend.fetch(req);
    },
  } as unknown as Fetcher;
}

const STALE_TOKEN = await makeToken('user-stale', 'https://wrong-issuer.test');

const PUBLIC_ENV = {
  ...TEST_ENV,
  ENVIRONMENT: 'production' as const,
  PAXAVER_API_CA: publicBackend(),
  PAXAVER_API_US: publicBackend(),
  PAXAVER_API_MX: publicBackend(),
};

// Authenticated calls need an environment whose issuer map trusts the test
// token (paxaver.dev/auth): development or staging, never production.
const PUBLIC_DEV_ENV = {
  ...TEST_ENV,
  PAXAVER_API_CA: publicBackend(),
  PAXAVER_API_US: publicBackend(),
  PAXAVER_API_MX: publicBackend(),
};

function mcpPost(body: unknown, env: Record<string, unknown> = PUBLIC_ENV, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request(app, 'https://mcp.paxaver.test/mcp', { method: 'POST', headers, body: JSON.stringify(body) }, env);
}

function structured(res: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  return res
    .json()
    .then((j) => (j as { result: { structuredContent: Record<string, unknown> } }).result.structuredContent);
}

function toolErrorCode(j: unknown): string | undefined {
  return (j as { result?: { structuredContent?: { error?: { code?: string } } } }).result?.structuredContent?.error
    ?.code;
}

describe('anonymous initialize and tools/list (#5450)', () => {
  it('initialize returns 200 and lists only the public tools', async () => {
    const res = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { instructions: string } };
    const listed = json.result.instructions.match(/Tools available for this account: (.*)\. Use tools\/list/)?.[1];
    expect(listed?.split(', ')).toEqual([...PUBLIC_TOOLS]);
    expect(json.result.instructions).not.toContain('subscription is required');
  });

  it('tools/list returns exactly the five public tools with schemas', async () => {
    const res = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { tools: { name: string; inputSchema: unknown }[] } };
    expect(json.result.tools.map((t) => t.name)).toEqual([...PUBLIC_TOOLS]);
    for (const tool of json.result.tools) {
      expect(tool.inputSchema).toBeDefined();
    }
  });

  it('works in development and staging environments too', async () => {
    for (const env of [
      { ...TEST_ENV },
      { ...TEST_ENV, ENVIRONMENT: 'staging' as const },
      { ...TEST_ENV, ENVIRONMENT: 'production' as const },
    ]) {
      const res = await mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, env);
      expect(res.status).toBe(200);
      const json = (await res.json()) as { result: { tools: { name: string }[] } };
      expect(json.result.tools).toHaveLength(5);
    }
  });
});

describe('anonymous tools/call on the public toolset', () => {
  it('find_school queries the public directory without a token or Authorization header', async () => {
    publicCalls.length = 0;
    const res = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'find_school', arguments: { q: 'demo' } },
    });
    expect(res.status).toBe(200);
    const data = await structured(res);
    expect((data.schools as unknown[]).length).toBe(1);
    expect(publicCalls).toEqual([{ method: 'GET', path: '/api/public/schools/search?q=demo', authorization: null }]);
  });

  it('school_profile returns the opted-in profile and 404s otherwise', async () => {
    const ok = await mcpPost({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'school_profile', arguments: { slug: 'demo-elementary' } },
    });
    const profile = await structured(ok);
    expect(profile.name).toBe('Demo Elementary');
    expect(profile.is_active).toBe(true);

    const missing = await mcpPost({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'school_profile', arguments: { slug: 'not-listed' } },
    });
    const missingJson = await missing.json();
    expect(toolErrorCode(missingJson)).toBe('NOT_FOUND');
  });

  it('public_school_events returns public events with query params', async () => {
    publicCalls.length = 0;
    const res = await mcpPost({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'public_school_events',
        arguments: { slug: 'demo-elementary', start: '2026-12-01', end: '2026-12-31', limit: 10 },
      },
    });
    const data = await structured(res);
    const events = data.events as Record<string, unknown>[];
    expect(events[0]?.name).toBe('PAC meeting');
    expect(events[0]?.isClosed).toBe(false);
    expect(publicCalls[0]?.path).toBe(
      '/api/public/schools/demo-elementary/events?start=2026-12-01&end=2026-12-31&limit=10',
    );
  });

  it('school_food_programs returns sourced items and honours filters', async () => {
    const res = await mcpPost({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'school_food_programs', arguments: {} },
    });
    const data = await structured(res);
    const items = data.items as Record<string, unknown>[];
    expect(items.length).toBe(2);
    for (const item of items) {
      expect(typeof item.sourceUrl).toBe('string');
      expect(typeof item.asOf).toBe('string');
      expect(typeof item.stale).toBe('boolean');
    }
    expect(items[0]?.id).toBe('alberta-school-nutrition-program');

    const bc = await mcpPost({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'school_food_programs', arguments: { province: 'bc' } },
    });
    expect(((await structured(bc)).items as unknown[]).length).toBe(0);
  });

  it('how_to_join serves every locale with steps, source and date', async () => {
    for (const locale of PUBLIC_LOCALES) {
      const res = await mcpPost({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'how_to_join', arguments: { locale } },
      });
      const data = await structured(res);
      expect(data.locale).toBe(locale);
      expect((data.steps as unknown[]).length).toBeGreaterThan(0);
      expect(data.sourceUrl).toBe('https://paxaver.ca/');
      expect(typeof data.asOf).toBe('string');
      expect(typeof data.stale).toBe('boolean');
    }
    const pac = await mcpPost({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'how_to_join', arguments: { locale: 'en', topic: 'pac', country: 'us' } },
    });
    const pacData = await structured(pac);
    expect(pacData.topic).toBe('pac');
    expect(pacData.siteUrl).toBe('https://paxaver.com/');
  });

  it('how_to_join never says Paxaver is free (#5733)', async () => {
    // Owner rule: public text says "no charge", never "free"; family
    // pricing says "on the web" until summer 2027 (D-038).
    const forbidden: Record<string, RegExp> = {
      en: /\bfree\b/i,
      fr: /gratuit/i,
      es: /gratis/i,
      zh: /免费/,
    };
    for (const [locale, pattern] of Object.entries(forbidden)) {
      for (const topic of ['parent', 'pac']) {
        const res = await mcpPost({
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'how_to_join', arguments: { locale, topic } },
        });
        const data = await structured(res);
        const text = [data.summary as string, ...((data.steps as { text: string }[]) ?? []).map((s) => s.text)].join(
          '\n',
        );
        expect(pattern.test(text), `${locale}/${topic}`).toBe(false);
      }
    }
  });

  it('reports argument problems as VALIDATION_ERROR tool results', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['find_school', { q: 'x' }],
      ['find_school', {}],
      ['school_profile', { slug: '../etc' }],
      ['public_school_events', { slug: 'demo-elementary', start: '2026-13-40' }],
      ['public_school_events', { slug: 'demo-elementary', start: '2026-12-31', end: '2026-12-01' }],
      ['public_school_events', { slug: 'demo-elementary', limit: 0 }],
      ['school_food_programs', { locale: 'de' }],
      ['how_to_join', {}],
      ['how_to_join', { locale: 'en', topic: 'admin' }],
      ['how_to_join', { locale: 'en', country: 'uk' }],
    ];
    for (const [name, args] of cases) {
      const res = await mcpPost({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name, arguments: args } });
      const json = await res.json();
      expect(toolErrorCode(json), `${name} ${JSON.stringify(args)}`).toBe('VALIDATION_ERROR');
    }
  });
});

describe('anonymous access stays closed everywhere else', () => {
  it('every non-public tool still returns 401 without a token', async () => {
    const privateTools = ALL_TOOLS.map((t) => t.name).filter((n) => !PUBLIC_TOOLS.has(n));
    for (const name of privateTools) {
      const res = await mcpPost({
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name, arguments: {} },
      });
      expect(res.status, name).toBe(401);
    }
  });

  it('a batch containing a private tools/call returns 401', async () => {
    const res = await mcpPost([
      { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'how_to_join', arguments: { locale: 'en' } } },
      { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'get_my_wallet_balance', arguments: {} } },
    ]);
    expect(res.status).toBe(401);
  });

  it('a batch of only public tools/call also returns 401 (batches stay authenticated)', async () => {
    const res = await mcpPost([
      { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'how_to_join', arguments: { locale: 'en' } } },
      { jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'find_school', arguments: { q: 'demo' } } },
    ]);
    expect(res.status).toBe(401);
  });
});

describe('signed-in behaviour is unchanged apart from the additions', () => {
  it('a subscribed caller gets the full catalog including the public tools', async () => {
    const res = await mcpPost({ jsonrpc: '2.0', id: 30, method: 'tools/list' }, PUBLIC_DEV_ENV, FULL_TOKEN);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { tools: { name: string }[] } };
    const names = json.result.tools.map((t) => t.name);
    expect(names).toHaveLength(ALL_TOOLS.length);
    for (const name of PUBLIC_TOOLS) expect(names).toContain(name);
  });

  it('an unsubscribed caller can call a public tool and sees it in tools/list', async () => {
    backendCalls.length = 0;
    const res = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: { name: 'how_to_join', arguments: { locale: 'fr' } },
      },
      PUBLIC_DEV_ENV,
      TEST_TOKEN,
    );
    expect(res.status).toBe(200);
    const data = await structured(res);
    expect(data.locale).toBe('fr');
    const list = await mcpPost({ jsonrpc: '2.0', id: 32, method: 'tools/list' }, PUBLIC_DEV_ENV, TEST_TOKEN);
    const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toContain('sign_out');
    for (const name of PUBLIC_TOOLS) expect(names).toContain(name);
    expect(names).not.toContain('get_my_context');
  });

  it('a stale token still reaches the public tools', async () => {
    const res = await mcpPost(
      { jsonrpc: '2.0', id: 33, method: 'tools/call', params: { name: 'how_to_join', arguments: { locale: 'en' } } },
      PUBLIC_ENV,
      STALE_TOKEN,
    );
    expect(res.status).toBe(200);
  });
});

describe('per-IP rate limit on anonymous public calls', () => {
  it('returns 429 when the limiter denies the request', async () => {
    const limitedEnv = {
      ...PUBLIC_ENV,
      PUBLIC_TOOL_RATE_LIMITER: {
        limit: async () => ({ success: false }),
      },
    };
    const res = await mcpPost(
      { jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: 'how_to_join', arguments: { locale: 'en' } } },
      limitedEnv,
    );
    expect(res.status).toBe(429);
  });
});
