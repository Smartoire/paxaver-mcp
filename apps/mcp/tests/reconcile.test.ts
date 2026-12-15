/**
 * 409 reconciliation (#5073): a conflicting write is re-read with the same
 * token and correlation id. A cancelled order is `already_done` (a success),
 * a different state is a CONFLICT with that state, and an unreadable state
 * is never a success.
 */

import { describe, it, expect } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';
import { toolErrorOf } from './tool-result.js';

interface Seen {
  method: string;
  path: string;
  correlationId: string | null;
}

function backendWith(writeStatus: number, writeBody: unknown, read: { status: number; body?: unknown }, seen: Seen[]) {
  return {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      const path = new URL(req.url).pathname;
      if (path === '/api/users/me/context') return mockBackend.fetch(req);
      if (path.startsWith('/api/lunch/orders/')) {
        seen.push({ method: req.method, path, correlationId: req.headers.get('X-Correlation-Id') });
      }
      if (req.method === 'GET' && path === '/api/lunch/orders/o1') {
        return Response.json(read.body ?? {}, { status: read.status });
      }
      if (req.method === 'GET' && path === '/api/lunch/orders/o1') return mockBackend.fetch(req);
      return Response.json(writeBody, { status: writeStatus });
    },
  };
}

function envFor(backend: unknown) {
  return { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend } as never;
}

async function call(name: string, args: Record<string, unknown>, env: unknown, correlationId = 'corr-test-1') {
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${FULL_TOKEN}`,
        'X-Correlation-Id': correlationId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }),
    },
    env as never,
  );
  return (await res.json()) as Record<string, unknown> & {
    result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
  };
}

const ALREADY_CANCELLED = { success: false, error: { code: 'ALREADY_CANCELLED', message: 'already' } };
const CANCELLED_ORDER = {
  success: true,
  data: { id: 'o1', status: 'cancelled', cancelledAt: '2026-12-01T10:00:00Z', cancelReason: 'cancelled_by_user' },
};

describe('409 reconciliation for lunch cancel (#5073)', () => {
  it('a repeated cancel whose re-read is cancelled is already_done: a success with the current state', async () => {
    const seen: Seen[] = [];
    const env = envFor(backendWith(409, ALREADY_CANCELLED, { status: 200, body: CANCELLED_ORDER }, seen));
    const json = await call('cancel_my_lunch_order', { order_id: 'o1' }, env);
    expect(json.error).toBeUndefined();
    expect(json.result?.isError).toBeUndefined();
    expect(json.result?.structuredContent).toMatchObject({
      outcome: 'already_done',
      orderId: 'o1',
      state: { id: 'o1', status: 'cancelled', cancelledAt: '2026-12-01T10:00:00Z', cancelReason: 'cancelled_by_user' },
    });
  });

  it('re-reads only with GET, under the same correlation id as the write (adapter-assigned)', async () => {
    const seen: Seen[] = [];
    const env = envFor(backendWith(409, ALREADY_CANCELLED, { status: 200, body: CANCELLED_ORDER }, seen));
    await call('cancel_my_lunch_order', { order_id: 'o1' }, env);
    expect(seen.map((s) => s.method)).toEqual(['POST', 'GET']);
    expect(seen[0]?.correlationId).toBeTruthy();
    expect(seen[1]?.correlationId).toBe(seen[0]?.correlationId);
  });

  it('a 409 whose re-read is not cancelled is a CONFLICT tool error carrying that state', async () => {
    const seen: Seen[] = [];
    const finalized = { success: true, data: { id: 'o1', status: 'finalized', cancelledAt: null } };
    const env = envFor(backendWith(409, ALREADY_CANCELLED, { status: 200, body: finalized }, seen));
    const json = await call('cancel_my_lunch_order', { order_id: 'o1' }, env);
    expect(json.error).toBeUndefined();
    expect(json.result?.isError).toBe(true);
    expect(toolErrorOf(json)).toMatchObject({ code: 'CONFLICT', retryable: false });
    expect(json.result?.structuredContent).toMatchObject({
      outcome: 'conflict',
      state: { id: 'o1', status: 'finalized', cancelledAt: null },
    });
  });

  it('an unreadable re-read keeps the original conflict: never a success', async () => {
    const env = envFor(backendWith(409, ALREADY_CANCELLED, { status: 500 }, []));
    const json = await call('cancel_my_lunch_order', { order_id: 'o1' }, env);
    expect(json.result?.isError).toBe(true);
    expect(json.result?.structuredContent).not.toHaveProperty('outcome');
    expect(toolErrorOf(json).code).toBe('CONFLICT');
    expect(toolErrorOf(json).message).toContain('could not be confirmed');
  });

  it('a re-read that is not an object is unconfirmed, never a success', async () => {
    const env = envFor(backendWith(409, ALREADY_CANCELLED, { status: 200, body: 'not json' }, []));
    const json = await call('cancel_my_lunch_order', { order_id: 'o1' }, env);
    expect(json.result?.isError).toBe(true);
    expect(toolErrorOf(json).message).toContain('could not be confirmed');
  });
});

describe('409 reconciliation for lunch payment (#5073)', () => {
  it('an unknown payment outcome whose order is finalized is already_done, with no second charge', async () => {
    const seen: Seen[] = [];
    const finalized = { success: true, data: { id: 'o1', status: 'finalized', cancelledAt: null } };
    const env = envFor(
      backendWith(
        409,
        { success: false, error: { code: 'IDEMPOTENCY_OUTCOME_UNKNOWN', message: 'x' } },
        { status: 200, body: finalized },
        seen,
      ),
    );
    const json = await call('pay_lunch_order_draft', { order_id: 'o1' }, env);
    expect(json.result?.isError).toBeUndefined();
    expect(json.result?.structuredContent).toMatchObject({ outcome: 'already_done', orderId: 'o1' });
    expect(seen.filter((s) => s.method === 'POST')).toHaveLength(1);
  });

  it('an unknown payment outcome whose order is still a draft is a CONFLICT', async () => {
    const draft = { success: true, data: { id: 'o1', status: 'draft', cancelledAt: null } };
    const env = envFor(
      backendWith(
        409,
        { success: false, error: { code: 'PAYMENT_STATE_UNKNOWN', message: 'x' } },
        { status: 200, body: draft },
        [],
      ),
    );
    const json = await call('pay_lunch_order_draft', { order_id: 'o1' }, env);
    expect(json.result?.isError).toBe(true);
    expect(toolErrorOf(json).code).toBe('CONFLICT');
    expect(json.result?.structuredContent).toMatchObject({ outcome: 'conflict', state: { status: 'draft' } });
  });
});

describe('409 without a registered reconciler (#5073)', () => {
  it('keeps the generic CONFLICT and reads nothing', async () => {
    const seen: Seen[] = [];
    const env = envFor(
      backendWith(
        409,
        { success: false, error: { code: 'CONFLICT', message: 'x' } },
        { status: 200, body: CANCELLED_ORDER },
        seen,
      ),
    );
    const json = await call('update_lunch_order_draft', { order_id: 'o1', items: [] }, env);
    expect(json.result?.isError).toBe(true);
    expect(toolErrorOf(json).code).toBe('CONFLICT');
    expect(json.result?.structuredContent).not.toHaveProperty('outcome');
    expect(seen.filter((s) => s.method === 'GET')).toHaveLength(0);
  });
});

/** A backend that answers each `METHOD /path` from a route table and records the reads. */
function routedBackend(
  writeStatus: number,
  writeBody: unknown,
  routes: Record<string, { status?: number; body?: unknown }>,
  seen: { method: string; path: string; query: string }[],
) {
  return {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      const url = new URL(req.url);
      if (url.pathname === '/api/users/me/context') return mockBackend.fetch(req);
      seen.push({ method: req.method, path: url.pathname, query: url.search });
      const key = `${req.method} ${url.pathname}`;
      if (req.method === 'GET' && routes[key]) {
        const route = routes[key];
        return Response.json(route.body ?? {}, { status: route.status ?? 200 });
      }
      if (req.method === 'POST' && url.pathname === writeRoute) {
        return Response.json(writeBody, { status: writeStatus });
      }
      return mockBackend.fetch(req);
    },
  };
}
let writeRoute = '';

const FREE_EVENT = { success: true, data: { id: 'e1', ticketPriceCents: 0 } };
const FREE_PROGRAM_LIST = { success: true, data: [{ id: 'p1', name: 'Chess', priceCents: 0 }] };

describe('409 reconciliation for programs and events (#5073)', () => {
  it('register_for_program: an active registration for this student is already_done', async () => {
    writeRoute = '/api/programs/registrations';
    const seen: { method: string; path: string; query: string }[] = [];
    const rows = { success: true, data: [{ id: 'r1', programId: 'p1', studentId: 'student-1', status: 'registered' }] };
    const env = envFor(
      routedBackend(
        409,
        { success: false, error: { code: 'CONFLICT', message: 'x' } },
        { 'GET /api/programs': { body: FREE_PROGRAM_LIST }, 'GET /api/programs/registrations': { body: rows } },
        seen,
      ),
    );
    const json = await call('register_for_program', { program_id: 'p1', student_id: 'student-1' }, env);
    expect(json.result?.isError).toBeUndefined();
    expect(json.result?.structuredContent).toMatchObject({
      outcome: 'already_done',
      state: { id: 'r1', status: 'registered' },
    });
    const read = seen.find((s) => s.method === 'GET' && s.path === '/api/programs/registrations');
    expect(read?.query).toContain('programId=p1');
    expect(read?.query).toContain('schoolSlug=');
  });

  it('cancel_program_registration: a cancelled row is already_done; a live row is a conflict', async () => {
    writeRoute = '/api/programs/registrations/r1/cancel';
    const cancelled = { success: true, data: [{ id: 'r1', programId: 'p1', studentId: 's1', status: 'cancelled' }] };
    const live = { success: true, data: [{ id: 'r1', programId: 'p1', studentId: 's1', status: 'registered' }] };
    const reg = (rows: unknown) =>
      envFor(
        routedBackend(
          409,
          { success: false, error: { code: 'CONFLICT', message: 'x' } },
          { 'GET /api/programs/registrations': { body: rows } },
          [],
        ),
      );
    const done = await call('cancel_program_registration', { registration_id: 'r1' }, reg(cancelled));
    expect(done.result?.structuredContent).toMatchObject({ outcome: 'already_done' });
    const stillLive = await call('cancel_program_registration', { registration_id: 'r1' }, reg(live));
    expect(stillLive.result?.isError).toBe(true);
    expect(stillLive.result?.structuredContent).toMatchObject({ outcome: 'conflict' });
  });

  it('cancel_program_registration: a registration the read cannot show is unconfirmed, never a success', async () => {
    writeRoute = '/api/programs/registrations/r9/cancel';
    const env = envFor(
      routedBackend(
        409,
        { success: false, error: { code: 'CONFLICT', message: 'x' } },
        { 'GET /api/programs/registrations': { body: { success: true, data: [] } } },
        [],
      ),
    );
    const json = await call('cancel_program_registration', { registration_id: 'r9' }, env);
    expect(json.result?.isError).toBe(true);
    expect(json.result?.structuredContent).not.toHaveProperty('outcome');
    expect(toolErrorOf(json).message).toContain('could not be confirmed');
  });

  it('register_for_event: a ticket for this event is already_done', async () => {
    writeRoute = '/api/events/e1/register';
    const tickets = { success: true, data: [{ id: 't1', eventId: 'e1', status: 'paid' }] };
    const env = envFor(
      routedBackend(
        409,
        { success: false, error: { code: 'CONFLICT', message: 'x' } },
        { 'GET /api/events/e1/detail': { body: FREE_EVENT }, 'GET /api/events/tickets/mine': { body: tickets } },
        [],
      ),
    );
    const json = await call('register_for_event', { event_id: 'e1', quantity: 1 }, env);
    expect(json.result?.isError).toBeUndefined();
    expect(json.result?.structuredContent).toMatchObject({
      outcome: 'already_done',
      state: { id: 't1', eventId: 'e1' },
    });
  });

  it('register_for_event: no ticket visible is unconfirmed, never a success', async () => {
    writeRoute = '/api/events/e1/register';
    const env = envFor(
      routedBackend(
        409,
        { success: false, error: { code: 'CONFLICT', message: 'x' } },
        {
          'GET /api/events/e1/detail': { body: FREE_EVENT },
          'GET /api/events/tickets/mine': { body: { success: true, data: [] } },
        },
        [],
      ),
    );
    const json = await call('register_for_event', { event_id: 'e1', quantity: 1 }, env);
    expect(json.result?.isError).toBe(true);
    expect(json.result?.structuredContent).not.toHaveProperty('outcome');
  });
});
