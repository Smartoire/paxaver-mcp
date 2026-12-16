/**
 * Issue #5086: the backend-confirmation relay. A mutating call that the
 * backend answers with 202 confirmation_required becomes an in-chat
 * elicitation for form clients, or an app-approval result for every
 * other client. An accepted elicitation relays to
 * POST /api/confirmations/:id/confirm; a decline calls /cancel. The MCP
 * never confirms by itself — the pending id lives only in the signed
 * requestState.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';

const ELICIT_META = {
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

const SUMMARY = 'Confirm payment: 12.50 from your Paxaver wallet.';

const calls: string[] = [];
const confirmBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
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
      return Response.json({ data: { cancelled: true } });
    }
    if (req.method === 'GET' && url.pathname === '/api/confirmations/pend-1') {
      return Response.json({ data: { status: 'pending', pendingId: 'pend-1', summary: SUMMARY } });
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
});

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

  it('a client without form elicitation gets the app-approval result', async () => {
    const res = await callTool('pay_lunch_order_draft', { order_id: 'draft-1' });
    const json = (await res.json()) as {
      result?: { resultType?: string; structuredContent?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('complete');
    const data = json.result?.structuredContent ?? {};
    expect(data.status).toBe('confirmation_required');
    expect(data.pendingId).toBe('pend-1');
    expect(data.approval).toBe('paxaver_app');
    expect(data.statusTool).toBe('get_confirmation_status');
    expect(String(data.message)).toMatch(/Paxaver app/i);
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

  it('get_confirmation_status reads the backend status', async () => {
    const res = await callTool('get_confirmation_status', { confirmation_id: 'pend-1' });
    const json = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> } };
    expect(calls).toContain('GET /api/confirmations/pend-1');
    expect(json.result?.structuredContent?.status).toBe('pending');
  });
});
