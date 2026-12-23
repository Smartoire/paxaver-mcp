/**
 * Issue #3682: child assistant credentials, the wallet-spend consent
 * error, guided-flow elicitation, and the get_my_context assistant
 * fields.
 *
 * - A child token sees only the three read tools and every other
 *   tools/call — canonical name or legacy alias — is refused before it
 *   reaches the backend.
 * - ASSISTANT_PAYMENTS_DISABLED maps to a readable -32602 that names the
 *   draft the user can pay in the Paxaver app.
 * - get_my_context reports assistantMode and assistantWalletSpend.
 * - A call missing required args returns an MCP InputRequiredResult when
 *   the client declared form elicitation, and the usual -32602 otherwise.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { CHILD_TOKEN, FULL_TOKEN, TEST_ENV, backendCalls, mockBackend } from './jwt-auth.js';

const ELICIT_META = {
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

function mcpPost(method: string, params: unknown, token: string, env: Record<string, unknown> = TEST_ENV) {
  return request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    env,
  );
}

function callTool(
  name: string,
  args: Record<string, unknown>,
  token = FULL_TOKEN,
  extra: Record<string, unknown> = {},
  env: Record<string, unknown> = TEST_ENV,
) {
  return mcpPost('tools/call', { name, arguments: args, ...extra }, token, env);
}

async function toolData(res: Response): Promise<Record<string, unknown>> {
  const json = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> } };
  return json.result?.structuredContent ?? {};
}

/** A failed tool call is a tool result with isError (#5073), not a protocol error. */
async function toolFailure(res: Response): Promise<{ code: string; message: string }> {
  const json = (await res.json()) as {
    result?: { isError?: boolean; structuredContent?: { error?: { code: string; message: string } } };
  };
  expect(json.result?.isError).toBe(true);
  return json.result?.structuredContent?.error ?? { code: '', message: '' };
}

async function rpcError(res: Response): Promise<{ code: number; message: string }> {
  const json = (await res.json()) as { error?: { code: number; message: string } };
  return json.error ?? { code: 0, message: '' };
}

// #4737: before the fix, signState/verifyState keyed elicitation states
// with the caller's own bearer token when INTERNAL_SERVICE_SECRET was
// unset, so the client could mint a valid paid-charge confirmation.
// These helpers reproduce that attack — they mirror the module-private
// b64url/HMAC code in src/tools/elicitation.ts on purpose.
function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signStateWithKey(payload: Record<string, unknown>, key: string): Promise<string> {
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${b64urlEncode(String.fromCharCode(...new Uint8Array(sig)))}`;
}

beforeEach(() => {
  backendCalls.length = 0;
});

describe('child assistant credential', () => {
  it('tools/list exposes only the three read tools', async () => {
    const res = await mcpPost('tools/list', {}, CHILD_TOKEN);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result?: { tools: { name: string }[] } };
    expect(json.result?.tools.map((t) => t.name)).toEqual(['get_my_context', 'list_my_lunch_orders', 'get_lunch_menu']);
  });

  it('refuses a write tool call before it reaches the backend', async () => {
    const res = await callTool(
      'create_lunch_order_draft',
      { menu_date: '2026-03-10', items: [{ menu_item_id: 'item-1', quantity: 1 }] },
      CHILD_TOKEN,
    );
    const err = await toolFailure(res);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toMatch(/read-only child assistant/i);
    expect(backendCalls.some((c) => c.includes('/api/lunch/orders/draft'))).toBe(false);
  });

  it('refuses get_quick_picks before it reaches the backend', async () => {
    const res = await callTool('get_quick_picks', {}, CHILD_TOKEN);
    const err = await toolFailure(res);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toMatch(/read-only child assistant/i);
    expect(backendCalls.some((c) => c.includes('/quick-picks'))).toBe(false);
  });

  it('refuses a write tool reached through a legacy alias', async () => {
    const res = await callTool('finalize_order', { order_id: 'draft-1' }, CHILD_TOKEN);
    const err = await toolFailure(res);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toMatch(/read-only child assistant/i);
    expect(backendCalls.some((c) => c.includes('/finalize'))).toBe(false);
  });

  it('still serves the read tools', async () => {
    const res = await callTool('list_my_lunch_orders', {}, CHILD_TOKEN);
    expect(res.status).toBe(200);
    expect(backendCalls).toContain('GET /api/lunch/orders');
  });

  it('get_my_context reports child mode and the narrowed student set', async () => {
    const res = await callTool('get_my_context', {}, CHILD_TOKEN);
    const out = await toolData(res);
    expect(out.assistantMode).toBe('child');
    expect(out.assistantWalletSpend).toBe(false);
    expect(out.email).toBeNull();
    expect(out.roles).toEqual([]);
    expect(out.students).toEqual([{ id: 'student-2', firstName: null, schoolSlug: 'test-school' }]);
    // The child path reads the narrowed context endpoint, never /api/users/me.
    expect(backendCalls.filter((c) => c === 'GET /api/users/me/context').length).toBeGreaterThanOrEqual(2);
    expect(backendCalls).not.toContain('GET /api/users/me');
  });
});

describe('get_my_context assistant fields', () => {
  it('reports parent mode and wallet spend on for a normal account', async () => {
    const res = await callTool('get_my_context', {}, FULL_TOKEN);
    const out = await toolData(res);
    expect(out.assistantMode).toBe('parent');
    // The mock /api/users/me carries no assistantWalletSpend — the shipped
    // default is ON.
    expect(out.assistantWalletSpend).toBe(true);
  });

  it('reports assistantWalletSpend false when the account turns it off', async () => {
    const meBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/users/me') {
          return Response.json({
            data: { firstName: 'Pat', assistantWalletSpend: false, students: [], roles: [] },
          });
        }
        return mockBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: meBackend, PAXAVER_API_US: meBackend };
    const res = await callTool('get_my_context', {}, FULL_TOKEN, {}, env);
    const out = await toolData(res);
    expect(out.assistantMode).toBe('parent');
    expect(out.assistantWalletSpend).toBe(false);
  });

  it('keeps every required key when the backend has no profile row', async () => {
    const noProfileBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/users/me') {
          return Response.json({ data: { assistantWalletSpend: true, students: [] } });
        }
        return mockBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: noProfileBackend, PAXAVER_API_US: noProfileBackend };
    const res = await callTool('get_my_context', {}, FULL_TOKEN, {}, env);
    const out = await toolData(res);
    expect(out).toHaveProperty('firstName', null);
    expect(out).toHaveProperty('schoolSlug', null);
    expect(out).toHaveProperty('schoolName', null);
    expect(out.students).toEqual([]);
  });
});

describe('ASSISTANT_PAYMENTS_DISABLED', () => {
  it('maps the consent error to a readable tool error naming the draft', async () => {
    const consentBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/lunch/orders/draft-9/finalize') {
          return Response.json(
            {
              success: false,
              error: {
                code: 'ASSISTANT_PAYMENTS_DISABLED',
                message:
                  'Assistant wallet payments are turned off for this account. Finish the payment in the Paxaver app, or turn on assistant payments in the account AI page.',
                details: { orderId: 'draft-9' },
              },
            },
            { status: 403 },
          );
        }
        return mockBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: consentBackend, PAXAVER_API_US: consentBackend };
    const res = await callTool('pay_lunch_order_draft', { order_id: 'draft-9' }, FULL_TOKEN, {}, env);
    const err = await toolFailure(res);
    expect(err.code).toBe('ASSISTANT_PAYMENTS_DISABLED');
    expect(err.message).toContain('draft-9');
    expect(err.message).toMatch(/Paxaver app/i);
    expect(err.message).toMatch(/assistant payments/i);
  });

  it('falls back to the order_id argument when details carry no id', async () => {
    const consentBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname.endsWith('/finalize')) {
          return Response.json(
            {
              success: false,
              error: { code: 'ASSISTANT_PAYMENTS_DISABLED', message: 'Assistant payments are off.' },
            },
            { status: 403 },
          );
        }
        return mockBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: consentBackend, PAXAVER_API_US: consentBackend };
    const res = await callTool('pay_lunch_order_draft', { order_id: 'draft-7' }, FULL_TOKEN, {}, env);
    const err = await toolFailure(res);
    expect(err.code).toBe('ASSISTANT_PAYMENTS_DISABLED');
    expect(err.message).toContain('draft-7');
  });
});

describe('guided-flow elicitation', () => {
  // States are signed with INTERNAL_SERVICE_SECRET only (#5086); TEST_ENV
  // has none, so the elicitation round-trips run under this env.
  const ENV = { ...TEST_ENV, INTERNAL_SERVICE_SECRET: 'test-internal-secret' };

  it('returns -32602 for a missing required arg without elicitation support', async () => {
    const res = await callTool('pay_lunch_order_draft', {});
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('order_id');
  });

  it('without INTERNAL_SERVICE_SECRET the missing-args flow fails closed (#5086)', async () => {
    const res = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, { _meta: ELICIT_META });
    const json = (await res.json()) as { result?: { resultType?: string }; error?: { code: number } };
    expect(json.result?.resultType).not.toBe('input_required');
    expect(json.error?.code).toBe(-32602);
  });

  it('a missing-args state signed with the caller token is refused (#5086)', async () => {
    const forged = await signStateWithKey(
      { v: 1, u: 'user-full', t: 'pay_lunch_order_draft', f: ['order_id'], exp: Date.now() + 60000 },
      FULL_TOKEN,
    );
    const res = await callTool(
      'pay_lunch_order_draft',
      {},
      FULL_TOKEN,
      {
        requestState: forged,
        inputResponses: { tool_args: { action: 'accept', content: { order_id: 'draft-9' } } },
      },
      ENV,
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('order_id');
    expect(backendCalls.some((c) => c.includes('/finalize'))).toBe(false);
  });

  it('returns input_required when the client declares form elicitation', async () => {
    const res = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as {
      result?: {
        resultType?: string;
        requestState?: string;
        inputRequests?: Record<string, { method: string; params: { mode: string; requestedSchema: unknown } }>;
      };
    };
    expect(json.result?.resultType).toBe('input_required');
    expect(json.result?.requestState).toBeTruthy();
    const req = json.result?.inputRequests?.tool_args;
    expect(req?.method).toBe('elicitation/create');
    expect(req?.params.mode).toBe('form');
    expect(req?.params.requestedSchema).toMatchObject({
      type: 'object',
      properties: { order_id: expect.anything() },
      required: ['order_id'],
    });
    // Nothing reached the backend.
    expect(backendCalls.some((c) => c.includes('/finalize'))).toBe(false);
  });

  it('an empty elicitation capability object also counts as form support', async () => {
    const res = await callTool(
      'pay_lunch_order_draft',
      {},
      FULL_TOKEN,
      { _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: {} } } },
      ENV,
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    expect(json.result?.resultType).toBe('input_required');
  });

  it('url-mode-only elicitation does not trigger input_required', async () => {
    const res = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, {
      _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { url: {} } } },
    });
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
  });

  it('a retry with accepted inputResponses completes the call', async () => {
    const first = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const requestState = firstJson.result?.requestState;
    expect(requestState).toBeTruthy();

    const res = await callTool(
      'pay_lunch_order_draft',
      {},
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { tool_args: { action: 'accept', content: { order_id: 'draft-9' } } },
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(backendCalls).toContain('POST /api/lunch/orders/draft-9/finalize');
  });

  it('a forged requestState is ignored — the elicited values are not merged', async () => {
    const res = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, {
      requestState: 'forged.payload.signature',
      inputResponses: { tool_args: { action: 'accept', content: { order_id: 'draft-9' } } },
    });
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('order_id');
    expect(backendCalls.some((c) => c.includes('/finalize'))).toBe(false);
  });

  it('a declined elicitation falls back to -32602', async () => {
    const first = await callTool('pay_lunch_order_draft', {}, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      {},
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
        inputResponses: { tool_args: { action: 'decline' } },
      },
      ENV,
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('order_id');
  });

  it('non-primitive missing args (arrays) cannot be elicited — -32602', async () => {
    const res = await callTool('create_lunch_order_draft', { menu_date: '2026-03-10' }, FULL_TOKEN, {
      _meta: ELICIT_META,
    });
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('items');
  });
});

describe('paid registration confirmation (#3805)', () => {
  // Event e-paid costs 1250 cents a ticket; e-free costs nothing.
  function eventBackend(prices: Record<string, unknown>) {
    return {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const match = /^\/api\/events\/([^/]+)\/detail$/.exec(new URL(req.url).pathname);
        if (req.method === 'GET' && match) {
          backendCalls.push(`${req.method} ${match[0]}`);
          return Response.json({
            data: { id: match[1], name: 'Spring Gala', ticketPriceCents: prices[match[1] ?? ''] },
          });
        }
        return mockBackend.fetch(req);
      },
    };
  }
  const backend = eventBackend({ 'e-paid': 1250, 'e-free': 0 });
  const ENV = {
    ...TEST_ENV,
    INTERNAL_SERVICE_SECRET: 'test-internal-secret',
    PAXAVER_API_CA: backend,
    PAXAVER_API_US: backend,
  };
  // The pre-#4737 posture: no signing secret — the paid gate must fail closed.
  const NO_SECRET_ENV = { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
  const registered = (id: string) => backendCalls.filter((c) => c === `POST /api/events/${id}/register`).length;

  type InputRequired = {
    result?: {
      resultType?: string;
      requestState?: string;
      inputRequests?: Record<string, { params: { mode: string; message: string; requestedSchema: unknown } }>;
    };
  };

  async function askConfirmation(args: Record<string, unknown>): Promise<string> {
    const res = await callTool('register_for_event', args, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    return json.result?.requestState ?? '';
  }

  it('a free event registers with no confirmation', async () => {
    const res = await callTool('register_for_event', { event_id: 'e-free', quantity: 3 }, FULL_TOKEN, {}, ENV);
    expect(res.status).toBe(200);
    expect((await res.json()) as { result?: unknown }).toHaveProperty('result');
    expect(registered('e-free')).toBe(1);
  });

  it('a paid event without form elicitation fails closed, no charge', async () => {
    const res = await callTool('register_for_event', { event_id: 'e-paid', quantity: 20 }, FULL_TOKEN, {}, ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(registered('e-paid')).toBe(0);
  });

  it('a paid event asks for confirmation of the total, no charge yet', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      ENV,
    );
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_charge;
    expect(req?.params.mode).toBe('form');
    expect(req?.params.message).toContain('25.00');
    expect(req?.params.message).toContain('2 tickets');
    expect(req?.params.requestedSchema).toMatchObject({ required: ['confirm'] });
    expect(registered('e-paid')).toBe(0);
  });

  it('an accepted confirmation registers once with the same quantity', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const calls: unknown[] = [];
    const recording = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (req.method === 'POST') calls.push(await req.clone().json());
        return backend.fetch(req);
      },
    };
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      { ...ENV, PAXAVER_API_CA: recording, PAXAVER_API_US: recording },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result?: { resultType?: string } }).result?.resultType).toBe('complete');
    expect(registered('e-paid')).toBe(1);
    expect(calls).toEqual([expect.objectContaining({ quantity: 2 })]);
  });

  it('a retried accepted confirmation keeps the same idempotency key across a bucket rollover (#5876)', async () => {
    const keys: (string | null)[] = [];
    const recording = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (req.method === 'POST' && new URL(req.url).pathname === '/api/events/e-paid/register') {
          keys.push(req.headers.get('Idempotency-Key'));
        }
        return backend.fetch(req);
      },
    };
    const env = { ...ENV, PAXAVER_API_CA: recording, PAXAVER_API_US: recording };
    const args = { event_id: 'e-paid', quantity: 2 };
    const requestState = await askConfirmation(args);
    const accept = {
      _meta: ELICIT_META,
      requestState,
      inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
    };
    const first = await callTool('register_for_event', args, FULL_TOKEN, accept, env);
    expect(first.status).toBe(200);

    // 11 minutes on: past the 10-minute key bucket, still inside the
    // 15-minute state — the replayed confirmation is the same operation.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    try {
      const second = await callTool('register_for_event', args, FULL_TOKEN, accept, env);
      expect(second.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(registered('e-paid')).toBe(2);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^mcp-register_for_event-[0-9a-f]{64}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it.each([
    ['a declined confirmation', { confirm_charge: { action: 'decline' } }],
    ['an accept without confirm: true', { confirm_charge: { action: 'accept', content: { confirm: false } } }],
    ['a retry with no response', undefined],
  ])('%s does not charge', async (_label, inputResponses) => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered('e-paid')).toBe(0);
  });

  it('a confirmation for another quantity does not charge', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 1 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 20 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered('e-paid')).toBe(0);
  });

  it('a confirmation does not survive a price change', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 1 });
    const repriced = eventBackend({ 'e-paid': 9999 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 1 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      { ...ENV, PAXAVER_API_CA: repriced, PAXAVER_API_US: repriced },
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered('e-paid')).toBe(0);
  });

  it('a forged confirmation state does not charge', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 1 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered('e-paid')).toBe(0);
  });

  it('without INTERNAL_SERVICE_SECRET no confirmation is issued and nothing charges (#4737)', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      NO_SECRET_ENV,
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(registered('e-paid')).toBe(0);
  });

  it('a state signed with the caller token is refused without the secret (#4737)', async () => {
    // The attack the userToken fallback allowed: the client holds its own
    // bearer token, which was the HMAC key for paid states.
    const requestState = await signStateWithKey(
      {
        v: 1,
        k: 'paid_registration',
        u: 'user-full',
        t: 'register_for_event',
        i: 'e-paid',
        q: 2,
        c: 2500,
        exp: Date.now() + 15 * 60 * 1000,
      },
      FULL_TOKEN,
    );
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      NO_SECRET_ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered('e-paid')).toBe(0);
  });

  it('an expired confirmation does not charge', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 1 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    try {
      const res = await callTool(
        'register_for_event',
        { event_id: 'e-paid', quantity: 1 },
        FULL_TOKEN,
        {
          _meta: ELICIT_META,
          requestState,
          inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
        },
        ENV,
      );
      expect((await rpcError(res)).code).toBe(-32602);
    } finally {
      vi.useRealTimers();
    }
    expect(registered('e-paid')).toBe(0);
  });

  it('an event whose price cannot be read counts as paid and fails closed', async () => {
    const unknown = eventBackend({});
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-x', quantity: 1 },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      { ...ENV, PAXAVER_API_CA: unknown, PAXAVER_API_US: unknown },
    );
    expect((await toolFailure(res)).code).toBe('UPSTREAM_UNAVAILABLE');
    expect(registered('e-x')).toBe(0);
  });

  it('a quantity outside 1 to 20 is refused before any backend call', async () => {
    for (const quantity of [0, 21]) {
      const res = await callTool('register_for_event', { event_id: 'e-free', quantity }, FULL_TOKEN, {}, ENV);
      expect((await rpcError(res)).code).toBe(-32602);
    }
    expect(backendCalls.some((c) => c.includes('/api/events/'))).toBe(false);
  });
});

describe('paid program registration confirmation (#4634)', () => {
  // p-paid costs 2500 cents and p-paid-2 costs 4000; p-free costs nothing.
  const programBackend = {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/programs') {
        backendCalls.push(`${req.method} ${url.pathname}`);
        return Response.json({
          data: [
            { id: 'p-free', name: 'Free Program', priceCents: 0 },
            { id: 'p-paid', name: 'Paid Program', priceCents: 2500 },
            { id: 'p-paid-2', name: 'Other Paid Program', priceCents: 4000 },
          ],
        });
      }
      return mockBackend.fetch(req);
    },
  };
  const ENV = {
    ...TEST_ENV,
    INTERNAL_SERVICE_SECRET: 'test-internal-secret',
    PAXAVER_API_CA: programBackend,
    PAXAVER_API_US: programBackend,
  };
  // The pre-#4737 posture: no signing secret — the paid gate must fail closed.
  const NO_SECRET_ENV = { ...TEST_ENV, PAXAVER_API_CA: programBackend, PAXAVER_API_US: programBackend };
  const registered = () => backendCalls.filter((c) => c === 'POST /api/programs/registrations').length;

  type InputRequired = {
    result?: {
      resultType?: string;
      requestState?: string;
      inputRequests?: Record<string, { params: { mode: string; message: string; requestedSchema: unknown } }>;
    };
  };

  const programArgs = { program_id: 'p-paid', student_id: 'student-1' };

  async function askConfirmation(args: Record<string, unknown>): Promise<string> {
    const res = await callTool('register_for_program', args, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    return json.result?.requestState ?? '';
  }

  it('a free program registers with no confirmation', async () => {
    const res = await callTool(
      'register_for_program',
      { program_id: 'p-free', student_id: 'student-1' },
      FULL_TOKEN,
      {},
      ENV,
    );
    expect(res.status).toBe(200);
    expect((await res.json()) as { result?: unknown }).toHaveProperty('result');
    expect(registered()).toBe(1);
  });

  it('a card payment registers without the wallet confirmation or the fee read', async () => {
    const res = await callTool('register_for_program', { ...programArgs, payment_method: 'card' }, FULL_TOKEN, {}, ENV);
    expect(res.status).toBe(200);
    expect((await res.json()) as { result?: unknown }).toHaveProperty('result');
    expect(registered()).toBe(1);
    expect(backendCalls).not.toContain('GET /api/programs');
  });

  it('an explicit wallet payment_method still asks for confirmation', async () => {
    const res = await callTool(
      'register_for_program',
      { ...programArgs, payment_method: 'wallet' },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      ENV,
    );
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    expect(registered()).toBe(0);
  });

  it('a priced program without form elicitation fails closed, no charge', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, {}, ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(registered()).toBe(0);
  });

  it('a priced program asks for confirmation of the fee, no charge yet', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_charge;
    expect(req?.params.mode).toBe('form');
    expect(req?.params.message).toContain('25.00');
    expect(req?.params.message).toContain('Paid Program');
    expect(req?.params.requestedSchema).toMatchObject({ required: ['confirm'] });
    expect(registered()).toBe(0);
  });

  it('an accepted confirmation registers once', async () => {
    const requestState = await askConfirmation(programArgs);
    const calls: unknown[] = [];
    const recording = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (req.method === 'POST') calls.push(await req.clone().json());
        return programBackend.fetch(req);
      },
    };
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      { ...ENV, PAXAVER_API_CA: recording, PAXAVER_API_US: recording },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result?: { resultType?: string } }).result?.resultType).toBe('complete');
    expect(registered()).toBe(1);
    expect(calls).toEqual([expect.objectContaining({ programId: 'p-paid', studentId: 'student-1' })]);
  });

  it.each([
    ['a declined confirmation', { confirm_charge: { action: 'decline' } }],
    ['an accept without confirm: true', { confirm_charge: { action: 'accept', content: { confirm: false } } }],
    ['a retry with no response', undefined],
  ])('%s does not charge', async (_label, inputResponses) => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('a confirmation for another program does not charge', async () => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      { program_id: 'p-paid-2', student_id: 'student-1' },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('a confirmation for one student does not charge another student', async () => {
    const twoStudents = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname !== '/api/users/me/context') return programBackend.fetch(req);
        const body = (await (await mockBackend.fetch(req)).json()) as { data: Record<string, unknown> };
        return Response.json({ data: { ...body.data, studentIds: ['student-1', 'student-2'] } });
      },
    };
    const WIDE_ENV = { ...ENV, PAXAVER_API_CA: twoStudents, PAXAVER_API_US: twoStudents };
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      { program_id: 'p-paid', student_id: 'student-2' },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      WIDE_ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('a confirmation does not survive a fee change', async () => {
    const requestState = await askConfirmation(programArgs);
    const repriced = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (req.method === 'GET' && url.pathname === '/api/programs') {
          backendCalls.push(`${req.method} ${url.pathname}`);
          return Response.json({
            data: [
              { id: 'p-free', name: 'Free Program', priceCents: 0 },
              { id: 'p-paid', name: 'Paid Program', priceCents: 9999 },
            ],
          });
        }
        return mockBackend.fetch(req);
      },
    };
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      { ...ENV, PAXAVER_API_CA: repriced, PAXAVER_API_US: repriced },
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('a forged confirmation state does not charge', async () => {
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('without INTERNAL_SERVICE_SECRET no confirmation is issued and nothing charges (#4737)', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, { _meta: ELICIT_META }, NO_SECRET_ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(registered()).toBe(0);
  });

  it('a state signed with the caller token is refused without the secret (#4737)', async () => {
    // The attack the userToken fallback allowed: the client holds its own
    // bearer token, which was the HMAC key for paid states.
    const requestState = await signStateWithKey(
      {
        v: 1,
        k: 'paid_registration',
        u: 'user-full',
        t: 'register_for_program',
        i: 'p-paid',
        q: 1,
        c: 2500,
        s: 'student-1',
        exp: Date.now() + 15 * 60 * 1000,
      },
      FULL_TOKEN,
    );
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      NO_SECRET_ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(registered()).toBe(0);
  });

  it('a program whose fee cannot be read fails closed', async () => {
    const res = await callTool(
      'register_for_program',
      { program_id: 'p-unknown', student_id: 'student-1' },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      ENV,
    );
    expect((await toolFailure(res)).code).toBe('UPSTREAM_UNAVAILABLE');
    expect(registered()).toBe(0);
  });
});

describe('paid campaign donation confirmation (#5105)', () => {
  interface DonationCall {
    method: string;
    path: string;
    body: Record<string, unknown> | undefined;
    idempotencyKey: string | null;
  }
  const donationCalls: DonationCall[] = [];

  beforeEach(() => {
    donationCalls.length = 0;
  });

  // camp-1 is the active campaign; POST /api/donations answers the real
  // 201 {success, data:{donationId, amountCents}} shape.
  const donationBackend = {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/fundraising') {
        backendCalls.push(`${req.method} ${url.pathname}`);
        return Response.json({
          data: [
            {
              id: 'camp-1',
              name: 'Spring Gala',
              description: null,
              goalCents: 50000,
              raisedCents: 0,
              startDate: null,
              endDate: null,
            },
          ],
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/donations') {
        let body: Record<string, unknown> | undefined;
        try {
          body = (await req.clone().json()) as Record<string, unknown>;
        } catch {
          body = undefined;
        }
        donationCalls.push({
          method: req.method,
          path: url.pathname,
          body,
          idempotencyKey: req.headers.get('Idempotency-Key'),
        });
        return Response.json(
          { success: true, data: { donationId: 'don-1', amountCents: body?.amount_cents ?? 0 } },
          { status: 201 },
        );
      }
      return mockBackend.fetch(req);
    },
  };
  const ENV = {
    ...TEST_ENV,
    INTERNAL_SERVICE_SECRET: 'test-internal-secret',
    PAXAVER_API_CA: donationBackend,
    PAXAVER_API_US: donationBackend,
  };
  const NO_SECRET_ENV = { ...TEST_ENV, PAXAVER_API_CA: donationBackend, PAXAVER_API_US: donationBackend };
  const donationArgs = { campaign_id: 'camp-1', amount_cents: 2500 };
  const donated = () => donationCalls.filter((c) => c.path === '/api/donations').length;

  type InputRequired = {
    result?: {
      resultType?: string;
      requestState?: string;
      inputRequests?: Record<string, { params: { mode: string; message: string; requestedSchema: unknown } }>;
    };
  };

  async function askConfirmation(
    args: Record<string, unknown> = donationArgs,
    env: Record<string, unknown> = ENV,
  ): Promise<string> {
    const res = await callTool('donate_to_campaign', args, FULL_TOKEN, { _meta: ELICIT_META }, env);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    return json.result?.requestState ?? '';
  }

  it('an amount below the 100-cent floor is refused before any backend call', async () => {
    for (const amount_cents of [0, 50, 99.5, '2500']) {
      const res = await callTool('donate_to_campaign', { ...donationArgs, amount_cents }, FULL_TOKEN, {}, ENV);
      expect((await rpcError(res)).code).toBe(-32602);
    }
    expect(backendCalls.some((c) => c.includes('/api/donations') || c.includes('/api/fundraising'))).toBe(false);
    expect(donated()).toBe(0);
  });

  it('a donation without form elicitation fails closed, no debit', async () => {
    const res = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, {}, ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(donated()).toBe(0);
  });

  it('a donation asks for confirmation of the amount and campaign, no debit yet', async () => {
    const res = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_charge;
    expect(req?.params.mode).toBe('form');
    expect(req?.params.message).toContain('25.00');
    expect(req?.params.message).toContain('Spring Gala');
    expect(req?.params.message).toContain('1 donation');
    expect(req?.params.requestedSchema).toMatchObject({ required: ['confirm'] });
    expect(donated()).toBe(0);
  });

  it('an accepted confirmation donates once with the snake_case body and an idempotency key', async () => {
    const requestState = await askConfirmation();
    const res = await callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result?: { resultType?: string; structuredContent?: unknown } };
    expect(json.result?.resultType).toBe('complete');
    expect(json.result?.structuredContent).toEqual({
      donationId: 'don-1',
      amountCents: 2500,
      operation: { status: 'completed', confirmed: true },
    });
    expect(donated()).toBe(1);
    const call = donationCalls.at(-1);
    expect(call?.body).toEqual({ school_slug: 'test-school', campaign_id: 'camp-1', amount_cents: 2500 });
    expect(call?.idempotencyKey).toMatch(/^mcp-donate_to_campaign-[0-9a-f]{64}$/);
  });

  it('a retried accepted confirmation keeps the same idempotency key across a bucket rollover (#5876)', async () => {
    const requestState = await askConfirmation();
    const accept = {
      _meta: ELICIT_META,
      requestState,
      inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
    };
    const first = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, accept, ENV);
    expect(first.status).toBe(200);
    const firstKey = donationCalls.at(-1)?.idempotencyKey;
    expect(firstKey).toMatch(/^mcp-donate_to_campaign-[0-9a-f]{64}$/);

    // 11 minutes on: the 10-minute key bucket has rolled over but the
    // 15-minute confirmation state is still valid — the same accepted
    // state must produce the same key so the backend debits once.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    try {
      const second = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, accept, ENV);
      expect(second.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(donated()).toBe(2);
    expect(donationCalls.at(-1)?.idempotencyKey).toBe(firstKey);
  });

  it('a freshly confirmed charge is a new operation with a new idempotency key (#5876)', async () => {
    const accept = (requestState: string) => ({
      _meta: ELICIT_META,
      requestState,
      inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
    });
    const firstState = await askConfirmation();
    await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, accept(firstState), ENV);
    const firstKey = donationCalls.at(-1)?.idempotencyKey;

    // A second confirmation round-trip mints a new state — a new charge,
    // never a replay of the first.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60 * 1000);
    try {
      const secondState = await askConfirmation();
      await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, accept(secondState), ENV);
    } finally {
      vi.useRealTimers();
    }
    expect(donated()).toBe(2);
    expect(donationCalls.at(-1)?.idempotencyKey).not.toBe(firstKey);
  });

  it.each([
    ['a declined confirmation', { confirm_charge: { action: 'decline' } }],
    ['an accept without confirm: true', { confirm_charge: { action: 'accept', content: { confirm: false } } }],
    ['a retry with no response', undefined],
  ])('%s does not donate', async (_label, inputResponses) => {
    const requestState = await askConfirmation();
    const res = await callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(donated()).toBe(0);
  });

  it('a confirmation for another amount does not donate', async () => {
    const requestState = await askConfirmation();
    const res = await callTool(
      'donate_to_campaign',
      { ...donationArgs, amount_cents: 3000 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(donated()).toBe(0);
  });

  it('a confirmation for another campaign does not donate', async () => {
    const requestState = await askConfirmation();
    const res = await callTool(
      'donate_to_campaign',
      { ...donationArgs, campaign_id: 'camp-2' },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(donated()).toBe(0);
  });

  it('a forged confirmation state does not donate', async () => {
    const res = await callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(donated()).toBe(0);
  });

  it('without INTERNAL_SERVICE_SECRET no confirmation is issued and nothing donates (#4737)', async () => {
    const res = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, { _meta: ELICIT_META }, NO_SECRET_ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Paxaver app');
    expect(donated()).toBe(0);
  });

  it('a child credential cannot donate', async () => {
    const res = await callTool('donate_to_campaign', donationArgs, CHILD_TOKEN, {}, ENV);
    const err = await toolFailure(res);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toMatch(/read-only child assistant/i);
    expect(donated()).toBe(0);
    expect(backendCalls.some((c) => c.includes('/api/donations'))).toBe(false);
  });

  it('an insufficient balance maps to the regional top-up page', async () => {
    const poorBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/donations') {
          return Response.json(
            { success: false, error: { code: 'INSUFFICIENT_BALANCE', message: 'Insufficient balance for donation' } },
            { status: 409 },
          );
        }
        return donationBackend.fetch(req);
      },
    };
    const env = { ...ENV, PAXAVER_API_CA: poorBackend, PAXAVER_API_US: poorBackend };
    const requestState = await askConfirmation(donationArgs, env);
    const res = await callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      env,
    );
    const err = await toolFailure(res);
    expect(err.code).toBe('INSUFFICIENT_FUNDS');
    expect(err.message).toContain('Insufficient wallet balance');
    expect(err.message).toContain('/wallet/top-up');
  });

  it('ASSISTANT_PAYMENTS_DISABLED relays the backend message', async () => {
    const disabledBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/donations') {
          return Response.json(
            {
              success: false,
              error: {
                code: 'ASSISTANT_PAYMENTS_DISABLED',
                message:
                  'Assistant wallet payments are turned off for this account. Turn them on in the account AI page.',
                details: {},
              },
            },
            { status: 403 },
          );
        }
        return donationBackend.fetch(req);
      },
    };
    const env = { ...ENV, PAXAVER_API_CA: disabledBackend, PAXAVER_API_US: disabledBackend };
    const requestState = await askConfirmation(donationArgs, env);
    const res = await callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      env,
    );
    const err = await toolFailure(res);
    expect(err.code).toBe('ASSISTANT_PAYMENTS_DISABLED');
    expect(err.message).toContain('Assistant wallet payments are turned off');
  });
});
