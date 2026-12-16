/**
 * One `mcp.tool_call` log line per tools/call, and the same correlation id
 * sent to the backend as X-Correlation-Id (#5093). The log line must never
 * carry tool arguments or user identifiers.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { CHILD_TOKEN, TEST_ENV, makeToken, mockBackend } from './jwt-auth.js';

const backendCorrelationIds: (string | null)[] = [];
const recordingBackend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    if (new URL(req.url).pathname !== '/api/users/me/context') {
      backendCorrelationIds.push(req.headers.get('X-Correlation-Id'));
    }
    return mockBackend.fetch(req);
  },
};
const ENV = { ...TEST_ENV, PAXAVER_API_CA: recordingBackend, PAXAVER_API_US: recordingBackend };
const FAILING_ENV = {
  ...TEST_ENV,
  PAXAVER_API_CA: {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      if (new URL(req.url).pathname === '/api/users/me/context') return mockBackend.fetch(req);
      return Response.json({ error: 'internal detail that must not be logged' }, { status: 500 });
    },
  },
};

const FULL_WITH_CLIENT = await makeToken('user-full', undefined, { clientId: 'client-test-1' });

function toolCall(name: string, args: Record<string, unknown>, token = FULL_WITH_CLIENT, env = ENV, id = 1) {
  return request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    },
    env,
  );
}

type Line = Record<string, unknown>;

function logText(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map(([line]) => String(line)).join('\n');
}

function logLines(spy: { mock: { calls: unknown[][] } }): Line[] {
  return logText(spy)
    .split('\n')
    .filter((line) => line.includes('"event":"mcp.tool_call"'))
    .map((line) => JSON.parse(line) as Line);
}

/** The single tool-call line of a test, asserting there is exactly one. */
function onlyLine(spy: { mock: { calls: unknown[][] } }): Line {
  const lines = logLines(spy);
  expect(lines).toHaveLength(1);
  return lines[0] as Line;
}

describe('mcp.tool_call log line', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    backendCorrelationIds.length = 0;
  });

  it('writes one ok line with the client, region and correlation id that the backend received', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await toolCall('get_lunch_menu', {});
    expect(res.status).toBe(200);

    const line = onlyLine(spy);
    expect(line).toMatchObject({
      event: 'mcp.tool_call',
      tool: 'get_lunch_menu',
      client_id: 'client-test-1',
      verified: true,
      region: 'ca',
      outcome: 'ok',
      error_code: null,
    });
    expect(typeof line.latency_ms).toBe('number');
    expect(backendCorrelationIds.length).toBeGreaterThan(0);
    for (const id of backendCorrelationIds) expect(id).toBe(line.correlation_id);
  });

  it('writes exactly the fixed field set and never the argument values or user identifiers', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await toolCall('get_lunch_menu', { month: 'SENTINEL-7f3a' });

    const line = onlyLine(spy);
    expect(Object.keys(line).sort()).toEqual(
      [
        'client_id',
        'correlation_id',
        'error_code',
        'event',
        'latency_ms',
        'outcome',
        'region',
        'tool',
        'verified',
      ].sort(),
    );
    const raw = logText(spy);
    expect(raw).not.toContain('SENTINEL-7f3a');
    expect(raw).not.toContain('user-full');
  });

  it('logs an unknown tool name as "unknown" with the error code', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await toolCall('definitely_not_a_tool', {});

    const line = onlyLine(spy);
    expect(line).toMatchObject({ tool: 'unknown', outcome: 'error', error_code: -32601 });
    expect(logText(spy)).not.toContain('definitely_not_a_tool');
  });

  it('still writes one line when a pre-dispatch gate refuses the call', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await toolCall('create_lunch_order_draft', {}, CHILD_TOKEN);

    const line = onlyLine(spy);
    expect(line).toMatchObject({ tool: 'create_lunch_order_draft', outcome: 'error', error_code: 'FORBIDDEN' });
  });

  it('logs a backend failure as an error line without the backend error text', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await toolCall('get_lunch_menu', {}, FULL_WITH_CLIENT, FAILING_ENV);
    expect(res.status).toBe(200);

    const line = onlyLine(spy);
    expect(line).toMatchObject({ tool: 'get_lunch_menu', outcome: 'error', error_code: 'INTERNAL_SERVER_ERROR' });
    expect(logText(spy)).not.toContain('internal detail');
  });

  it('gives two concurrent calls two lines and two distinct correlation ids', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await Promise.all([
      toolCall('get_lunch_menu', {}, FULL_WITH_CLIENT, ENV, 1),
      toolCall('get_lunch_menu', {}, FULL_WITH_CLIENT, ENV, 2),
    ]);

    const lines = logLines(spy);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.correlation_id).not.toBe(lines[1]?.correlation_id);
  });
});

describe('mcp.tool_call log line for reconciled writes (#5073)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A lunch cancel whose 409 is re-read as `state`; the re-read is the only GET. */
  function cancelEnv(state: { status: string }) {
    const backend = {
      async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof input === 'string' ? new Request(input, init) : input;
        const path = new URL(req.url).pathname;
        if (path === '/api/users/me/context') return mockBackend.fetch(req);
        if (req.method === 'GET' && path === '/api/lunch/orders/o1') {
          return Response.json({ success: true, data: { id: 'o1', ...state } });
        }
        return Response.json(
          { success: false, error: { code: 'ALREADY_CANCELLED', message: 'already' } },
          { status: 409 },
        );
      },
    };
    return { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
  }

  it('logs a repeated cancel that is already_done as outcome ok with no error code', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await toolCall(
      'cancel_my_lunch_order',
      { order_id: 'o1' },
      FULL_WITH_CLIENT,
      cancelEnv({ status: 'cancelled' }),
    );
    expect(res.status).toBe(200);

    expect(onlyLine(spy)).toMatchObject({ tool: 'cancel_my_lunch_order', outcome: 'ok', error_code: null });
  });

  it('logs a repeated cancel whose order is in another state as an error with the string code CONFLICT', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await toolCall('cancel_my_lunch_order', { order_id: 'o1' }, FULL_WITH_CLIENT, cancelEnv({ status: 'paid' }));

    expect(onlyLine(spy)).toMatchObject({ tool: 'cancel_my_lunch_order', outcome: 'error', error_code: 'CONFLICT' });
  });
});
