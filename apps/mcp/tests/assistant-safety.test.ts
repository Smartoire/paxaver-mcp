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

describe('paid event registration — the backend confirmation (#5869)', () => {
  // The backend answers a tool-token paid registration with 202
  // confirmation_required (#5085) and the MCP relays it (#5086); the MCP
  // keeps no gate of its own. e-paid costs 1250 cents a ticket; e-free
  // costs nothing.
  function eventBackend(prices: Record<string, number>) {
    return {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        const register = /^\/api\/events\/([^/]+)\/register$/.exec(url.pathname);
        if (req.method === 'POST' && register) {
          backendCalls.push(`${req.method} ${register[0]}`);
          const eventId = register[1] ?? '';
          let body: Record<string, unknown>;
          try {
            body = (await req.clone().json()) as Record<string, unknown>;
          } catch {
            body = {};
          }
          const quantity = body.quantity;
          if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
            return Response.json(
              { success: false, error: { code: 'VALIDATION', message: 'Invalid request body' } },
              { status: 400 },
            );
          }
          const price = prices[eventId] ?? 0;
          if (price > 0) {
            return Response.json(
              {
                success: true,
                data: {
                  status: 'confirmation_required',
                  eventId,
                  amountCents: price * quantity,
                  confirmationId: `pend-${eventId}`,
                  expiresAt: '2026-12-24T00:05:00Z',
                },
              },
              { status: 202 },
            );
          }
          return Response.json(
            { data: { id: 'ticket-1', eventId, quantity, totalCents: 0, status: 'paid' } },
            { status: 201 },
          );
        }
        const confirmation = /^\/api\/confirmations\/([^/]+)\/(confirm|cancel)$/.exec(url.pathname);
        if (req.method === 'POST' && confirmation) {
          backendCalls.push(`${req.method} ${confirmation[0]}`);
          if (confirmation[2] === 'cancel') return Response.json({ data: { cancelled: true } });
          return Response.json({
            data: { id: 'ticket-9', eventId: 'e-paid', quantity: 2, totalCents: 2500, status: 'paid' },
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
  // The pre-#4737 posture: no signing secret — the 202 falls back to the
  // confirmation-unavailable result.
  const NO_SECRET_ENV = { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
  const registered = (id: string) => backendCalls.filter((c) => c === `POST /api/events/${id}/register`).length;
  const confirmCalls = () => backendCalls.filter((c) => c === 'POST /api/confirmations/pend-e-paid/confirm').length;
  const cancelCalls = () => backendCalls.filter((c) => c === 'POST /api/confirmations/pend-e-paid/cancel').length;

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

  it('a paid event without form elicitation gets the confirmation-unavailable result, no confirm', async () => {
    const res = await callTool('register_for_event', { event_id: 'e-paid', quantity: 2 }, FULL_TOKEN, {}, ENV);
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    const data = json.result?.structuredContent ?? {};
    expect(data.status).toBe('confirmation_required');
    expect(data.pendingId).toBe('pend-e-paid');
    expect(data.summary).toBe('Confirm the registration: 25.00 CAD will be charged to your Paxaver wallet.');
    expect(data.approval).toBe('unavailable');
    expect(registered('e-paid')).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('a paid event asks for confirmation through the backend 202, no confirm yet', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      ENV,
    );
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_pending;
    expect(req?.params.mode).toBe('form');
    // The user must see what the wallet loses before accepting.
    expect(req?.params.message).toBe('Confirm the registration: 25.00 CAD will be charged to your Paxaver wallet.');
    expect(req?.params.requestedSchema).toMatchObject({ properties: { confirm: { type: 'boolean' } } });
    // Clients treat a required boolean differently (#6241).
    expect(req?.params.requestedSchema).not.toHaveProperty('required');
    expect(registered('e-paid')).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('an accepted confirmation relays to the backend confirm endpoint once', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result?: { resultType?: string } }).result?.resultType).toBe('complete');
    expect(confirmCalls()).toBe(1);
    // The parked registration ran on the backend — the tool was not re-called.
    expect(registered('e-paid')).toBe(1);
  });

  it('a declined confirmation cancels the pending row and does not confirm', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'decline' } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(cancelCalls()).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('a retried accepted confirmation keeps the same idempotency key across a bucket rollover (#5876)', async () => {
    const keys: (string | null)[] = [];
    const recording = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (req.method === 'POST' && new URL(req.url).pathname === '/api/confirmations/pend-e-paid/confirm') {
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
      inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
    };
    const first = await callTool('register_for_event', args, FULL_TOKEN, accept, env);
    expect(first.status).toBe(200);

    // 11 minutes on: past the 10-minute key bucket, still inside the
    // 15-minute state — the relay key names the pending confirmation, so
    // the replayed confirmation is the same operation.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    try {
      const second = await callTool('register_for_event', args, FULL_TOKEN, accept, env);
      expect(second.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(registered('e-paid')).toBe(1);
    expect(keys).toEqual(['mcp-confirm-pend-e-paid', 'mcp-confirm-pend-e-paid']);
  });

  it.each([
    ['confirm: false', { action: 'accept', content: { confirm: false } }],
    ['no confirm value', { action: 'accept', content: {} }],
    ['no content', { action: 'accept' }],
  ])('an accept with %s cancels the pending row and does not confirm (#6241)', async (_label, answer) => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses: { confirm_pending: answer } },
      ENV,
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Nothing was changed or charged');
    expect(cancelCalls()).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('a retry with no response re-issues the elicitation', async () => {
    const requestState = await askConfirmation({ event_id: 'e-paid', quantity: 2 });
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState },
      ENV,
    );
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    expect(json.result?.inputRequests?.confirm_pending?.params.message).toContain('25.00 CAD');
    expect(confirmCalls()).toBe(0);
    expect(cancelCalls()).toBe(0);
  });

  it('a forged confirmation state does not confirm', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 1 },
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    // The forged state is ignored: the call runs again, gets a fresh 202
    // and issues a new elicitation — still no confirm.
    expect(json.result?.resultType).toBe('input_required');
    expect(registered('e-paid')).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('without INTERNAL_SERVICE_SECRET the 202 falls back to the confirmation-unavailable result', async () => {
    const res = await callTool(
      'register_for_event',
      { event_id: 'e-paid', quantity: 2 },
      FULL_TOKEN,
      { _meta: ELICIT_META },
      NO_SECRET_ENV,
    );
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    expect(json.result?.structuredContent?.approval).toBe('unavailable');
    expect(confirmCalls()).toBe(0);
  });

  it('a quantity outside 1 to 20 is refused by the backend before any charge', async () => {
    for (const quantity of [0, 21]) {
      const res = await callTool('register_for_event', { event_id: 'e-paid', quantity }, FULL_TOKEN, {}, ENV);
      expect((await toolFailure(res)).code).toBe('VALIDATION_ERROR');
    }
    expect(confirmCalls()).toBe(0);
  });
});

describe('paid program registration — the backend confirmation (#5869)', () => {
  // p-paid costs 2500 cents and p-paid-2 costs 4000; p-free costs
  // nothing. The backend answers a tool-token wallet charge with 202
  // confirmation_required (#5085) and the MCP relays it (#5086); the MCP
  // keeps no gate of its own.
  const programBackend = {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const url = new URL(req.url);
      if (req.method === 'POST' && url.pathname === '/api/programs/registrations') {
        backendCalls.push(`${req.method} ${url.pathname}`);
        let body: Record<string, unknown>;
        try {
          body = (await req.clone().json()) as Record<string, unknown>;
        } catch {
          body = {};
        }
        const programId = body.programId;
        const price = programId === 'p-paid' ? 2500 : programId === 'p-paid-2' ? 4000 : 0;
        // The backend refuses a card checkout to an assistant token before
        // any seat or charge (#4631).
        if (price > 0 && body.paymentMethod === 'card') {
          return Response.json(
            {
              success: false,
              error: {
                code: 'VALIDATION',
                message: 'Assistant requests pay from the wallet only; card checkout is not available',
              },
            },
            { status: 400 },
          );
        }
        if (price > 0 && body.paymentMethod !== 'card') {
          return Response.json(
            {
              success: true,
              data: {
                status: 'confirmation_required',
                programId,
                amountCents: price,
                confirmationId: `pend-${programId}`,
                expiresAt: '2026-12-24T00:05:00Z',
              },
            },
            { status: 202 },
          );
        }
        return Response.json(
          {
            data: {
              id: 'reg-1',
              programId,
              status: 'registered',
              amountCents: price,
              paymentStatus: price > 0 ? 'pending' : 'not_required',
              paymentMethod: price > 0 ? body.paymentMethod : null,
            },
          },
          { status: 201 },
        );
      }
      const confirmation = /^\/api\/confirmations\/([^/]+)\/(confirm|cancel)$/.exec(url.pathname);
      if (req.method === 'POST' && confirmation) {
        backendCalls.push(`${req.method} ${confirmation[0]}`);
        if (confirmation[2] === 'cancel') return Response.json({ data: { cancelled: true } });
        return Response.json({
          data: {
            id: 'reg-9',
            programId: 'p-paid',
            status: 'registered',
            amountCents: 2500,
            paymentStatus: 'paid',
            paymentMethod: 'wallet',
          },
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
  // The pre-#4737 posture: no signing secret — the 202 falls back to the
  // confirmation-unavailable result.
  const NO_SECRET_ENV = { ...TEST_ENV, PAXAVER_API_CA: programBackend, PAXAVER_API_US: programBackend };
  const posted = () => backendCalls.filter((c) => c === 'POST /api/programs/registrations').length;
  const confirmCalls = (id: string) => backendCalls.filter((c) => c === `POST /api/confirmations/${id}/confirm`).length;
  const cancelCalls = (id: string) => backendCalls.filter((c) => c === `POST /api/confirmations/${id}/cancel`).length;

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
    expect(posted()).toBe(1);
  });

  it('a card payment is refused by the backend for an assistant token', async () => {
    const res = await callTool('register_for_program', { ...programArgs, payment_method: 'card' }, FULL_TOKEN, {}, ENV);
    const err = await toolFailure(res);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it('a priced program without form elicitation gets the confirmation-unavailable result, no confirm', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, {}, ENV);
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    const data = json.result?.structuredContent ?? {};
    expect(data.status).toBe('confirmation_required');
    expect(data.pendingId).toBe('pend-p-paid');
    expect(data.summary).toBe('Confirm the registration: 25.00 CAD will be charged to your Paxaver wallet.');
    expect(data.approval).toBe('unavailable');
    expect(posted()).toBe(1);
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it('a priced program asks for confirmation through the backend 202, no confirm yet', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_pending;
    expect(req?.params.mode).toBe('form');
    // The user must see what the wallet loses before accepting.
    expect(req?.params.message).toBe('Confirm the registration: 25.00 CAD will be charged to your Paxaver wallet.');
    expect(req?.params.requestedSchema).toMatchObject({ properties: { confirm: { type: 'boolean' } } });
    // Clients treat a required boolean differently (#6241).
    expect(req?.params.requestedSchema).not.toHaveProperty('required');
    expect(posted()).toBe(1);
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it('an accepted confirmation relays to the backend confirm endpoint once', async () => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result?: { resultType?: string } }).result?.resultType).toBe('complete');
    expect(confirmCalls('pend-p-paid')).toBe(1);
    // The parked registration ran on the backend — the tool was not re-called.
    expect(posted()).toBe(1);
  });

  it('a declined confirmation cancels the pending row and does not confirm', async () => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'decline' } },
      },
      ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(cancelCalls('pend-p-paid')).toBe(1);
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it.each([
    ['confirm: false', { action: 'accept', content: { confirm: false } }],
    ['no confirm value', { action: 'accept', content: {} }],
    ['no content', { action: 'accept' }],
  ])('an accept with %s cancels the pending row and does not confirm (#6241)', async (_label, answer) => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses: { confirm_pending: answer } },
      ENV,
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Nothing was changed or charged');
    expect(cancelCalls('pend-p-paid')).toBe(1);
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it('a retry with no response re-issues the elicitation', async () => {
    const requestState = await askConfirmation(programArgs);
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState },
      ENV,
    );
    const json = (await res.json()) as InputRequired;
    expect(json.result?.resultType).toBe('input_required');
    expect(json.result?.inputRequests?.confirm_pending?.params.message).toContain('25.00 CAD');
    expect(confirmCalls('pend-p-paid')).toBe(0);
    expect(cancelCalls('pend-p-paid')).toBe(0);
  });

  it('a forged confirmation state does not confirm', async () => {
    const res = await callTool(
      'register_for_program',
      programArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
      ENV,
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    // The forged state is ignored: the call runs again, gets a fresh 202
    // and issues a new elicitation — still no confirm.
    expect(json.result?.resultType).toBe('input_required');
    expect(posted()).toBe(1);
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });

  it('without INTERNAL_SERVICE_SECRET the 202 falls back to the confirmation-unavailable result', async () => {
    const res = await callTool('register_for_program', programArgs, FULL_TOKEN, { _meta: ELICIT_META }, NO_SECRET_ENV);
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    expect(json.result?.structuredContent?.approval).toBe('unavailable');
    expect(confirmCalls('pend-p-paid')).toBe(0);
  });
});

describe('paid campaign donation — the backend confirmation (#6271)', () => {
  // POST /api/donations answers a tool token with 202 confirmation_required
  // (#6247) and the MCP relays it; the MCP keeps no gate of its own. Like the
  // backend, the 202 is cached under the idempotency key, a pending id is
  // claimed once, and a repeated confirm key replays the first result.
  let debits: { campaignId: unknown; amountCents: unknown }[] = [];
  let donationPosts: { body: Record<string, unknown>; idempotencyKey: string | null }[] = [];
  let confirmKeys: (string | null)[] = [];
  let pending = new Map<string, { body: Record<string, unknown>; status: string }>();
  let parkedByKey = new Map<string, string>();
  let confirmedByKey = new Map<string, unknown>();
  let campaignName = 'Spring Gala';
  let campaignListStatus = 200;

  beforeEach(() => {
    debits = [];
    donationPosts = [];
    confirmKeys = [];
    pending = new Map();
    parkedByKey = new Map();
    confirmedByKey = new Map();
    campaignName = 'Spring Gala';
    campaignListStatus = 200;
  });

  const donationBackend = {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const url = new URL(req.url);
      const key = req.headers.get('Idempotency-Key');
      if (req.method === 'GET' && url.pathname === '/api/fundraising') {
        if (campaignListStatus !== 200) return Response.json({ success: false }, { status: campaignListStatus });
        return Response.json({ success: true, data: [{ id: 'camp-1', name: campaignName }] });
      }
      if (req.method === 'POST' && url.pathname === '/api/donations') {
        const body = (await req.json()) as Record<string, unknown>;
        donationPosts.push({ body, idempotencyKey: key });
        const id = parkedByKey.get(key ?? '') ?? `pend-${pending.size + 1}`;
        if (!pending.has(id)) pending.set(id, { body, status: 'pending' });
        parkedByKey.set(key ?? '', id);
        const amountCents = pending.get(id)?.body.amount_cents as number;
        return Response.json(
          {
            success: true,
            data: {
              status: 'confirmation_required',
              amountCents,
              confirmationId: id,
              expiresAt: '2026-12-29T00:05:00Z',
              summary: `Pay $${(amountCents / 100).toFixed(2)} from your Paxaver wallet: a donation to Test School.`,
            },
          },
          { status: 202 },
        );
      }
      const match = /^\/api\/confirmations\/([^/]+)(?:\/(confirm|cancel))?$/.exec(url.pathname);
      if (match) {
        const row = pending.get(match[1] ?? '');
        if (!match[2] && row) return Response.json({ success: true, data: { status: row.status } });
        if (match[2] === 'confirm') {
          confirmKeys.push(key);
          const replay = confirmedByKey.get(key ?? '');
          if (replay) return Response.json(replay, { status: 201 });
        }
        if (row?.status !== 'pending') {
          return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 });
        }
        if (match[2] === 'cancel') {
          row.status = 'cancelled';
          return Response.json({ success: true, data: { cancelled: true } });
        }
        row.status = 'confirmed';
        debits.push({ campaignId: row.body.campaign_id, amountCents: row.body.amount_cents });
        const done = { success: true, data: { donationId: 'don-1', amountCents: row.body.amount_cents } };
        confirmedByKey.set(key ?? '', done);
        return Response.json(done, { status: 201 });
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
  const SUMMARY = 'Pay $25.00 from your Paxaver wallet: a donation to Test School. Campaign: "Spring Gala".';
  const ACCEPT = { action: 'accept', content: { confirm: true } };

  type ToolJson = {
    result?: {
      resultType?: string;
      requestState?: string;
      structuredContent?: Record<string, unknown>;
      inputRequests?: Record<string, { params: { mode: string; message: string; requestedSchema: unknown } }>;
      _meta?: Record<string, unknown>;
    };
  };

  async function ask(args: Record<string, unknown> = donationArgs): Promise<NonNullable<ToolJson['result']>> {
    const res = await callTool('donate_to_campaign', args, FULL_TOKEN, { _meta: ELICIT_META }, ENV);
    const { result } = (await res.json()) as ToolJson;
    expect(result?.resultType).toBe('input_required');
    return result ?? {};
  }

  function answer(requestState: string | undefined, confirmPending?: unknown) {
    return callTool(
      'donate_to_campaign',
      donationArgs,
      FULL_TOKEN,
      {
        _meta: ELICIT_META,
        requestState,
        ...(confirmPending ? { inputResponses: { confirm_pending: confirmPending } } : {}),
      },
      ENV,
    );
  }

  it('an amount below the 100-cent floor is refused before any donation call', async () => {
    for (const amount_cents of [0, 50, 100.5, '2500']) {
      const res = await callTool('donate_to_campaign', { ...donationArgs, amount_cents }, FULL_TOKEN, {}, ENV);
      expect((await rpcError(res)).code).toBe(-32602);
    }
    expect(donationPosts).toEqual([]);
  });

  it('one donation shows one form with the amount and the campaign, and accept debits once', async () => {
    const form = await ask();
    expect(Object.keys(form.inputRequests ?? {})).toEqual(['confirm_pending']);
    const params = form.inputRequests?.confirm_pending?.params;
    expect(params?.mode).toBe('form');
    expect(params?.message).toBe(SUMMARY);
    // Clients treat a required boolean differently (#6241).
    expect(params?.requestedSchema).not.toHaveProperty('required');
    expect(debits).toEqual([]);

    const res = await answer(form.requestState, ACCEPT);
    const { result } = (await res.json()) as ToolJson;
    expect(result?.resultType).toBe('complete');
    expect(result?.structuredContent).toEqual({
      donationId: 'don-1',
      amountCents: 2500,
      operation: { status: 'completed', confirmed: true },
    });
    expect(debits).toEqual([{ campaignId: 'camp-1', amountCents: 2500 }]);
    expect(donationPosts).toHaveLength(1);
    expect(donationPosts[0]?.body).toEqual({ school_slug: 'test-school', campaign_id: 'camp-1', amount_cents: 2500 });
    expect(donationPosts[0]?.idempotencyKey).toMatch(/^mcp-donate_to_campaign-[0-9a-f]{64}$/);
  });

  it('the campaign name is cleaned before it reaches the form', async () => {
    campaignName = 'Spring\u200b \u202eGala';
    expect((await ask()).inputRequests?.confirm_pending?.params.message).toBe(SUMMARY);
  });

  it('an unreadable campaign list still shows the amount and says the name is missing', async () => {
    campaignListStatus = 500;
    expect((await ask()).inputRequests?.confirm_pending?.params.message).toBe(
      'Pay $25.00 from your Paxaver wallet: a donation to Test School. The campaign name could not be read.',
    );
    expect(debits).toEqual([]);
  });

  it.each([
    ['a decline', { action: 'decline' }],
    ['a cancel', { action: 'cancel' }],
    ['an accept with confirm: false', { action: 'accept', content: { confirm: false } }],
    ['an accept with no confirm value', { action: 'accept', content: {} }],
    ['an accept with no content', { action: 'accept' }],
  ])('%s debits nothing and drops the pending donation', async (_label, response) => {
    const { requestState } = await ask();
    const err = await rpcError(await answer(requestState, response));
    expect(err.code).toBe(-32602);
    expect(err.message).toContain('Nothing was changed or charged');
    expect(debits).toEqual([]);
    expect(pending.get('pend-1')?.status).toBe('cancelled');
  });

  it.each([
    ['a client without form elicitation', {}, ENV],
    ['a server without INTERNAL_SERVICE_SECRET', { _meta: ELICIT_META }, NO_SECRET_ENV],
  ])('%s gets the confirmation-unavailable result, no debit', async (_label, extra, env) => {
    const res = await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, extra, env);
    const { result } = (await res.json()) as ToolJson;
    expect(result?.resultType).toBe('complete');
    expect(result?.structuredContent).toMatchObject({
      status: 'confirmation_required',
      pendingId: 'pend-1',
      summary: SUMMARY,
      approval: 'unavailable',
    });
    expect(result?._meta).toEqual({ 'io.paxaver/untrustedFields': ['summary'] });
    expect(confirmKeys).toEqual([]);
    expect(debits).toEqual([]);
  });

  it('a retry of the same call and of the same confirmation donates once', async () => {
    // Fixed inside one 10-minute key bucket, so the first retry cannot straddle it.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const bucket = 10 * 60 * 1000;
      vi.setSystemTime(Math.floor(Date.now() / bucket) * bucket + 1000);
      const first = await ask();
      const again = await ask();
      expect(donationPosts[1]?.idempotencyKey).toBe(donationPosts[0]?.idempotencyKey);
      expect(pending.size).toBe(1);

      expect((await answer(first.requestState, ACCEPT)).status).toBe(200);
      expect((await answer(again.requestState, ACCEPT)).status).toBe(200);
      // A replay past the key bucket, still inside the 15-minute state.
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      expect((await answer(first.requestState, ACCEPT)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(new Set(confirmKeys)).toEqual(new Set(['mcp-confirm-pend-1']));
    expect(debits).toHaveLength(1);
  });

  it('accept donates what the form showed, not changed arguments on the retry', async () => {
    const { requestState } = await ask();
    await callTool(
      'donate_to_campaign',
      { campaign_id: 'camp-2', amount_cents: 9900 },
      FULL_TOKEN,
      { _meta: ELICIT_META, requestState, inputResponses: { confirm_pending: ACCEPT } },
      ENV,
    );
    expect(debits).toEqual([{ campaignId: 'camp-1', amountCents: 2500 }]);
  });

  it.each([
    ['no answer', undefined],
    ['a forged state', 'forged.payload.signature'],
  ])('a retry with %s shows the form again, no debit', async (_label, forged) => {
    const { requestState } = await ask();
    const res = await answer(forged ?? requestState, forged ? ACCEPT : undefined);
    const { result } = (await res.json()) as ToolJson;
    expect(result?.resultType).toBe('input_required');
    expect(result?.inputRequests?.confirm_pending?.params.message).toBe(SUMMARY);
    expect(debits).toEqual([]);
  });

  it('a child credential cannot donate', async () => {
    const res = await callTool('donate_to_campaign', donationArgs, CHILD_TOKEN, {}, ENV);
    const err = await toolFailure(res);
    expect(err.code).toBe('FORBIDDEN');
    expect(err.message).toMatch(/read-only child assistant/i);
    expect(donationPosts).toEqual([]);
  });

  function refusingEnv(status: number, error: Record<string, unknown>) {
    const refusing = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/donations') {
          return Response.json({ success: false, error }, { status });
        }
        return donationBackend.fetch(req);
      },
    };
    return { ...ENV, PAXAVER_API_CA: refusing, PAXAVER_API_US: refusing };
  }

  it('an insufficient balance maps to the regional top-up page', async () => {
    const env = refusingEnv(409, { code: 'CONFLICT', message: 'Insufficient balance for donation' });
    const err = await toolFailure(await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, {}, env));
    expect(err.code).toBe('INSUFFICIENT_FUNDS');
    expect(err.message).toContain('Insufficient wallet balance');
    expect(err.message).toContain('/wallet/top-up');
  });

  it('ASSISTANT_PAYMENTS_DISABLED relays the backend message', async () => {
    const env = refusingEnv(403, {
      code: 'ASSISTANT_PAYMENTS_DISABLED',
      message: 'Assistant wallet payments are turned off for this account. Turn them on in the account AI page.',
      details: {},
    });
    const err = await toolFailure(await callTool('donate_to_campaign', donationArgs, FULL_TOKEN, {}, env));
    expect(err.code).toBe('ASSISTANT_PAYMENTS_DISABLED');
    expect(err.message).toContain('Assistant wallet payments are turned off');
  });
});
