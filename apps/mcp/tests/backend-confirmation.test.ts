/**
 * Issue #5086: the backend-confirmation relay. A mutating call that the
 * backend answers with 202 confirmation_required becomes an in-chat
 * elicitation for form clients, or a not-completed result for every
 * other client. An accepted elicitation relays to
 * POST /api/confirmations/:id/confirm; a decline calls /cancel. The MCP
 * never confirms by itself — the pending id lives only in the signed
 * requestState.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';
import { toolErrorOf } from './tool-result.js';

const ELICIT_META = {
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

const SUMMARY = 'Confirm payment: 12.50 from your Paxaver wallet.';

const calls: string[] = [];
const idemKeys: string[] = [];
let cancelStatus = 200;
const confirmBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
    idemKeys.push(`${req.method} ${url.pathname} ${req.headers.get('Idempotency-Key') ?? ''}`);
    if (req.method === 'POST' && url.pathname === '/api/lunch/orders/draft-1/finalize') {
      return Response.json(
        {
          success: true,
          data: {
            confirmationRequired: true,
            pendingId: 'pend-1',
            summary: SUMMARY,
            expiresAt: '2026-12-15T12:05:00Z',
          },
        },
        { status: 202 },
      );
    }
    if (req.method === 'POST' && url.pathname === '/api/confirmations/pend-1/confirm') {
      return Response.json({ data: { orderId: 'order-9', status: 'finalized', itemTotalCents: 1200 } });
    }
    if (req.method === 'POST' && url.pathname === '/api/confirmations/pend-1/cancel') {
      if (cancelStatus !== 200) return Response.json({ error: 'cancel failed' }, { status: cancelStatus });
      return Response.json({ data: { cancelled: true } });
    }
    return mockBackend.fetch(req);
  },
};

const ENV = {
  ...TEST_ENV,
  INTERNAL_SERVICE_SECRET: 'test-internal-secret',
  PAXAVER_API_CA: confirmBackend,
  PAXAVER_API_US: confirmBackend,
};

function mcpPost(method: string, params: unknown, token: string, env: Record<string, unknown> = ENV) {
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

function callTool(name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return mcpPost('tools/call', { name, arguments: args, ...extra }, FULL_TOKEN);
}

async function rpcError(res: Response): Promise<{ code: number; message: string }> {
  const json = (await res.json()) as { error?: { code: number; message: string } };
  return json.error ?? { code: 0, message: '' };
}

const confirmCalls = () => calls.filter((c) => c === 'POST /api/confirmations/pend-1/confirm').length;
const cancelCalls = () => calls.filter((c) => c === 'POST /api/confirmations/pend-1/cancel').length;
const finalizeCalls = () => calls.filter((c) => c === 'POST /api/lunch/orders/draft-1/finalize').length;

beforeEach(() => {
  calls.length = 0;
  idemKeys.length = 0;
  cancelStatus = 200;
});

const ORDER_CHANGE_ARGS = {
  order_id: 'ord-1',
  items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 2 }],
};

const orderChangeBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
    if (req.method === 'POST' && url.pathname === '/api/lunch/orders/ord-1/change') {
      return Response.json(
        {
          success: true,
          data: {
            status: 'confirmation_required',
            orderId: 'ord-1',
            deltaCents: 450,
            direction: 'debit',
            amountCents: 450,
            newTotalCents: 1290,
            confirmationId: 'pend-2',
            expiresAt: '2026-12-16T12:05:00Z',
          },
        },
        { status: 202 },
      );
    }
    if (req.method === 'POST' && url.pathname === '/api/confirmations/pend-2/confirm') {
      return Response.json({
        data: { orderId: 'ord-1', status: 'finalized', itemTotalCents: 1290, deltaCents: 450, unchanged: false },
      });
    }
    return mockBackend.fetch(req);
  },
};

const ORDER_CHANGE_ENV = {
  ...TEST_ENV,
  INTERNAL_SERVICE_SECRET: 'test-internal-secret',
  PAXAVER_API_CA: orderChangeBackend,
  PAXAVER_API_US: orderChangeBackend,
};

describe('backend confirmation relay (#5086)', () => {
  it('a 202 confirmation_required becomes an elicitation for form clients', async () => {
    const res = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const json = (await res.json()) as {
      result?: {
        resultType?: string;
        requestState?: string;
        inputRequests?: Record<string, { method: string; params: { mode: string; message: string } }>;
      };
    };
    expect(json.result?.resultType).toBe('input_required');
    expect(json.result?.requestState).toBeTruthy();
    const req = json.result?.inputRequests?.confirm_pending;
    expect(req?.method).toBe('elicitation/create');
    expect(req?.params.mode).toBe('form');
    expect(req?.params.message).toContain('12.50');
    expect(finalizeCalls()).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('an accepted elicitation relays to the backend confirm endpoint once', async () => {
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const requestState = firstJson.result?.requestState;
    expect(requestState).toBeTruthy();

    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
    );
    const json = (await res.json()) as { result?: { resultType?: string; structuredContent?: unknown } };
    expect(json.result?.resultType).toBe('complete');
    expect(confirmCalls()).toBe(1);
    // The parked operation ran on the backend — the tool itself was not re-called.
    expect(finalizeCalls()).toBe(1);
  });

  it('a declined elicitation cancels the pending confirmation and does not confirm', async () => {
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
        inputResponses: { confirm_pending: { action: 'decline' } },
      },
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(cancelCalls()).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('a retry with no response re-issues the elicitation', async () => {
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
      },
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    expect(json.result?.resultType).toBe('input_required');
    expect(confirmCalls()).toBe(0);
    expect(cancelCalls()).toBe(0);
  });

  it('a client without form elicitation gets the confirmation-unavailable result', async () => {
    const res = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' });
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    const data = json.result?.structuredContent ?? {};
    expect(data.status).toBe('confirmation_required');
    expect(data.pendingId).toBe('pend-1');
    expect(data.approval).toBe('unavailable');
    expect(String(data.message)).toMatch(/not completed/i);
    expect(String(data.message)).toMatch(/nothing was charged or changed/i);
    expect(String(data.message)).toMatch(/Paxaver/);
    expect(String(data.message)).not.toMatch(/approve it in the Paxaver app/i);
    expect(confirmCalls()).toBe(0);
  });

  it('a forged confirmation state never reaches the confirm endpoint', async () => {
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: 'forged.payload.signature',
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    // The forged state is ignored: the call runs again, gets a fresh 202
    // and issues a new elicitation — still no confirm.
    expect(json.result?.resultType).toBe('input_required');
    expect(confirmCalls()).toBe(0);
    expect(cancelCalls()).toBe(0);
  });

  it('change_lunch_order 202 shows the priced delta in the elicitation (#5103)', async () => {
    const res = await mcpPost(
      'tools/call',
      { name: 'change_lunch_order', arguments: ORDER_CHANGE_ARGS, _meta: ELICIT_META },
      FULL_TOKEN,
      ORDER_CHANGE_ENV,
    );
    const json = (await res.json()) as {
      result?: {
        resultType?: string;
        requestState?: string;
        inputRequests?: Record<string, { method: string; params: { message: string } }>;
      };
    };
    expect(json.result?.resultType).toBe('input_required');
    expect(json.result?.requestState).toBeTruthy();
    const message = json.result?.inputRequests?.confirm_pending?.params.message ?? '';
    expect(message).toContain('4.50');
    expect(message).toContain('12.90');
    expect(message).toMatch(/charged to your Paxaver wallet/i);
    expect(calls.filter((c) => c === 'POST /api/lunch/orders/ord-1/change').length).toBe(1);
    expect(confirmCalls()).toBe(0);
  });

  it('an accepted order-change confirmation relays to the backend confirm endpoint', async () => {
    const first = await mcpPost(
      'tools/call',
      { name: 'change_lunch_order', arguments: ORDER_CHANGE_ARGS, _meta: ELICIT_META },
      FULL_TOKEN,
      ORDER_CHANGE_ENV,
    );
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const requestState = firstJson.result?.requestState;
    expect(requestState).toBeTruthy();

    const res = await mcpPost(
      'tools/call',
      {
        name: 'change_lunch_order',
        arguments: ORDER_CHANGE_ARGS,
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
      FULL_TOKEN,
      ORDER_CHANGE_ENV,
    );
    const json = (await res.json()) as { result?: { resultType?: string; structuredContent?: unknown } };
    expect(json.result?.resultType).toBe('complete');
    expect(calls.filter((c) => c === 'POST /api/confirmations/pend-2/confirm').length).toBe(1);
    // The parked change ran on the backend — the tool itself was not re-called.
    expect(calls.filter((c) => c === 'POST /api/lunch/orders/ord-1/change').length).toBe(1);
  });

  it('change_lunch_order without form elicitation gets the confirmation-unavailable result', async () => {
    const res = await mcpPost(
      'tools/call',
      { name: 'change_lunch_order', arguments: ORDER_CHANGE_ARGS },
      FULL_TOKEN,
      ORDER_CHANGE_ENV,
    );
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    const data = json.result?.structuredContent ?? {};
    expect(data.status).toBe('confirmation_required');
    expect(data.pendingId).toBe('pend-2');
    expect(data.approval).toBe('unavailable');
    expect(String(data.summary)).toContain('4.50');
  });

  it('an accepted confirmation sends a deterministic Idempotency-Key (#5371)', async () => {
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
        inputResponses: { confirm_pending: { action: 'accept', content: { confirm: true } } },
      },
    );
    const json = (await res.json()) as { result?: { resultType?: string } };
    expect(json.result?.resultType).toBe('complete');
    expect(idemKeys).toContain('POST /api/confirmations/pend-1/confirm mcp-confirm-pend-1');
  });

  it('a declined confirmation sends the cancel Idempotency-Key (#5371)', async () => {
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
        inputResponses: { confirm_pending: { action: 'decline' } },
      },
    );
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(idemKeys).toContain('POST /api/confirmations/pend-1/cancel mcp-cancel-pend-1');
  });

  it('a failed cancel is surfaced as an error, not swallowed (#5371)', async () => {
    cancelStatus = 500;
    const first = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' }, { _meta: ELICIT_META });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const res = await callTool(
      'pay_lunch_order_draft',
      { order_id: 'draft-1' },
      {
        _meta: ELICIT_META,
        requestState: firstJson.result?.requestState,
        inputResponses: { confirm_pending: { action: 'decline' } },
      },
    );
    const json = await res.json();
    expect(toolErrorOf(json).code).toBe('INTERNAL_SERVER_ERROR');
    expect(cancelCalls()).toBe(1);
    expect(confirmCalls()).toBe(0);
  });
});
