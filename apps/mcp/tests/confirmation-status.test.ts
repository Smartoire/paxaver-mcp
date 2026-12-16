/**
 * Issue #5341: get_confirmation_status — the read side of the backend
 * confirmation route (GET /api/confirmations/:id, #5363). A known id
 * returns its status; an unknown, used or foreign id reads as not found;
 * a token whose grant lacks the mapped wallet:read scope is refused before
 * the call reaches the backend.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend, makeToken, backendCalls } from './jwt-auth.js';

const calls: string[] = [];
const statusBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
    if (req.method === 'GET' && url.pathname === '/api/confirmations/pend-1') {
      return Response.json({ data: { status: 'pending', expiresAt: '2026-12-16T12:05:00Z' } });
    }
    if (req.method === 'GET' && url.pathname === '/api/confirmations/done-1') {
      return Response.json({ data: { status: 'confirmed', expiresAt: '2026-12-16T12:05:00Z' } });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/confirmations/')) {
      return Response.json(
        { success: false, error: { code: 'NOT_FOUND', message: '0X5363F001: Confirmation not found' } },
        { status: 404 },
      );
    }
    return mockBackend.fetch(req);
  },
};

const ENV = {
  ...TEST_ENV,
  PAXAVER_API_CA: statusBackend,
  PAXAVER_API_US: statusBackend,
};

// A narrow grant that covers lunch reads but not wallet:read — the scope
// the backend maps to GET /api/confirmations/:id.
const NO_WALLET_READ_TOKEN = await makeToken('user-full', undefined, { scope: 'openid tools lunch:read' });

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

function callTool(name: string, args: Record<string, unknown>, token: string = FULL_TOKEN) {
  return mcpPost('tools/call', { name, arguments: args }, token);
}

beforeEach(() => {
  calls.length = 0;
  backendCalls.length = 0;
});

describe('get_confirmation_status (#5341)', () => {
  it('is listed in tools/list for a full-grant token', async () => {
    const res = await mcpPost('tools/list', {}, FULL_TOKEN);
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toContain('get_confirmation_status');
  });

  it('a known confirmation id returns its status', async () => {
    const res = await callTool('get_confirmation_status', { confirmation_id: 'pend-1' });
    const json = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> } };
    expect(json.result?.structuredContent).toMatchObject({
      status: 'pending',
      expiresAt: '2026-12-16T12:05:00Z',
    });
    expect(calls).toContain('GET /api/confirmations/pend-1');
  });

  it('a finished confirmation reports its outcome', async () => {
    const res = await callTool('get_confirmation_status', { confirmation_id: 'done-1' });
    const json = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> } };
    expect(json.result?.structuredContent).toMatchObject({ status: 'confirmed' });
  });

  it('an unknown id returns the not-found error', async () => {
    const res = await callTool('get_confirmation_status', { confirmation_id: 'nope' });
    const json = (await res.json()) as { error?: { code: number; message: string } };
    expect(json.error?.code).toBe(-32001);
    expect(json.error?.message).toContain('not found');
  });

  it('a token without the mapped wallet:read scope is refused before the backend', async () => {
    const res = await callTool('get_confirmation_status', { confirmation_id: 'pend-1' }, NO_WALLET_READ_TOKEN);
    expect(res.status).toBe(403);
    expect(res.headers.get('WWW-Authenticate')).toContain('error="insufficient_scope"');
    expect(res.headers.get('WWW-Authenticate')).toContain('scope="wallet:read"');
    expect(calls.filter((c) => c.startsWith('GET /api/confirmations/'))).toEqual([]);
  });
});
