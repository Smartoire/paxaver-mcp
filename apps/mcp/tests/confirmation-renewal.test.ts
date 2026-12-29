/**
 * Issue #5869: the backend caches its 202 confirmation_required under the
 * idempotency key, so an identical call in the same 10-minute window gets
 * the same confirmation id back. When that confirmation was declined or has
 * expired it can never be confirmed, so the MCP asks for a new one. A
 * confirmation the user accepted stays replayed: the call never buys twice.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';

const REGISTER_PATHS = new Set(['/api/events/event-1/register', '/api/programs/registrations']);
const TTL_MS = 5 * 60 * 1000;

// The parts of the backend contract that matter here: a keyed 2xx is
// replayed, minting sweeps expired pending rows, and a confirm or cancel
// deletes the pending row first and then records the outcome best-effort.
let replies: Map<string, { status: number; body: unknown }>;
let pending: Map<string, { exp: number }>;
let done: Map<string, { status: 'confirmed' | 'cancelled'; exp: number }>;
let outcomeWriteFails: boolean;
let charges: number;
let minted: number;
let statusReadCode: number;

function answer(method: string, path: string): { status: number; body: unknown } {
  if (method === 'POST' && REGISTER_PATHS.has(path)) {
    for (const [id, row] of pending) if (row.exp <= Date.now()) pending.delete(id);
    const id = `conf-${++minted}`;
    const exp = Date.now() + TTL_MS;
    pending.set(id, { exp });
    return {
      status: 202,
      body: {
        success: true,
        data: {
          status: 'confirmation_required',
          amountCents: 2500,
          confirmationId: id,
          expiresAt: new Date(exp).toISOString(),
        },
      },
    };
  }
  const [, id = '', action] = /^\/api\/confirmations\/([^/]+)(?:\/(confirm|cancel))?$/.exec(path) ?? [];
  const row = pending.get(id);
  if (method === 'GET') {
    if (statusReadCode !== 200) return { status: statusReadCode, body: { success: false } };
    const outcome = done.get(id);
    const found = row ? { status: row.exp <= Date.now() ? 'expired' : 'pending', exp: row.exp } : outcome;
    if (!found) return { status: 404, body: { success: false } };
    const data = { status: found.status, expiresAt: new Date(found.exp).toISOString() };
    return { status: 200, body: { success: true, data } };
  }
  if (!row) return { status: 404, body: { success: false } };
  pending.delete(id);
  if (row.exp <= Date.now()) return { status: 410, body: { success: false } };
  if (!outcomeWriteFails) done.set(id, { status: action === 'confirm' ? 'confirmed' : 'cancelled', exp: row.exp });
  if (action === 'confirm') charges++;
  return { status: 200, body: { success: true, data: { registrationId: 'reg-1', status: 'confirmed' } } };
}

const backend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    const { pathname } = new URL(req.url);
    if (!REGISTER_PATHS.has(pathname) && !pathname.startsWith('/api/confirmations/')) return mockBackend.fetch(req);
    const key = req.headers.get('Idempotency-Key');
    const slot = `${pathname} ${key}`;
    const reply = (key && replies.get(slot)) || answer(req.method, pathname);
    if (key && reply.status < 300) replies.set(slot, reply);
    return Response.json(reply.body, { status: reply.status });
  },
};

const ENV = {
  ...TEST_ENV,
  INTERNAL_SERVICE_SECRET: 'test-internal-secret',
  PAXAVER_API_CA: backend,
  PAXAVER_API_US: backend,
};

const EVENT = { name: 'register_for_event', arguments: { event_id: 'event-1', quantity: 1 } };

async function call(tool: { name: string; arguments: Record<string, unknown> }, extra: Record<string, unknown> = {}) {
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...tool, ...extra } }),
    },
    ENV,
  );
  return (await res.json()) as {
    result?: {
      requestState?: string;
      resultType?: string;
      isError?: boolean;
      structuredContent?: { pendingId?: string };
    };
  };
}

/** The confirmation id a client without forms gets the not-completed result for. */
const pendingId = async (tool = EVENT) => (await call(tool)).result?.structuredContent?.pendingId;

const FORM = { _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } } };

/** Ask as a form client and answer the form. */
async function askAndAnswer(tool: typeof EVENT, action: 'accept' | 'decline') {
  const asked = await call(tool, FORM);
  return call(tool, {
    ...FORM,
    requestState: asked.result?.requestState,
    inputResponses: { confirm_pending: { action, ...(action === 'accept' ? { content: { confirm: true } } : {}) } },
  });
}

beforeEach(() => {
  replies = new Map();
  pending = new Map();
  done = new Map();
  outcomeWriteFails = false;
  charges = 0;
  minted = 0;
  statusReadCode = 200;
  // The start of a 10-minute window, so every step below stays inside it.
  vi.useFakeTimers({ toFake: ['Date'], now: Math.ceil(Date.now() / 600_000) * 600_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a dead backend confirmation is not replayed (#5869)', () => {
  it.each([EVENT, { name: 'register_for_program', arguments: { program_id: 'prog-1', student_id: 'student-1' } }])(
    '$name can be confirmed after the user declined it',
    async (tool) => {
      await askAndAnswer(tool as typeof EVENT, 'decline');
      const second = await askAndAnswer(tool as typeof EVENT, 'accept');
      expect(second.result?.resultType).toBe('complete');
      expect(second.result?.isError).not.toBe(true);
      expect(charges).toBe(1);
    },
  );

  it('declining again still gives a new confirmation', async () => {
    await askAndAnswer(EVENT, 'decline');
    await askAndAnswer(EVENT, 'decline');
    await askAndAnswer(EVENT, 'accept');
    expect(charges).toBe(1);
  });

  it('an expired confirmation is replaced', async () => {
    expect(await pendingId()).toBe('conf-1');
    vi.setSystemTime(Date.now() + TTL_MS + 1000);
    expect(await pendingId()).toBe('conf-2');
    expect(minted).toBe(2);
  });

  it('a live confirmation is replayed, not replaced', async () => {
    expect(await pendingId()).toBe('conf-1');
    expect(await pendingId()).toBe('conf-1');
    expect(minted).toBe(1);
  });

  it('a confirmed registration is not bought again, also after the expiry time', async () => {
    await askAndAnswer(EVENT, 'accept');
    vi.setSystemTime(Date.now() + TTL_MS + 1000);
    await askAndAnswer(EVENT, 'accept');
    expect(minted).toBe(1);
    expect(charges).toBe(1);
  });

  it('an unreadable status keeps the replayed confirmation', async () => {
    expect(await pendingId()).toBe('conf-1');
    vi.setSystemTime(Date.now() + TTL_MS + 1000);
    statusReadCode = 403;
    expect(await pendingId()).toBe('conf-1');
    expect(minted).toBe(1);
  });

  it('a confirmed registration whose outcome was not recorded is not offered again', async () => {
    outcomeWriteFails = true;
    await askAndAnswer(EVENT, 'accept');
    vi.setSystemTime(Date.now() + TTL_MS + 1000);
    // The status reads 404 here, the same as an expired row that was swept.
    expect(await pendingId()).toBe('conf-1');
    expect(minted).toBe(1);
    expect(charges).toBe(1);
  });
});
