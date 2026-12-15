/**
 * Tool execution errors (#5073): a failed backend call is a tool result with
 * `isError: true` and a stable public code. 401 stays a protocol error.
 */

import { describe, it, expect } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { TEST_ENV, TEST_TOKEN, mockBackend, makeToken } from './jwt-auth.js';
import { backendToolError, PUBLIC_TOOL_ERROR_CODES } from '../src/lib/errors.js';
import { toolErrorOf } from './tool-result.js';

const FULL_WITH_CLIENT = await makeToken('user-full', undefined, { clientId: 'client-test-1' });

function envReturning(status: number, body: unknown) {
  const backend = {
    async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof input === 'string' ? new Request(input, init) : input;
      if (new URL(req.url).pathname === '/api/users/me/context') return mockBackend.fetch(req);
      return typeof body === 'string' ? new Response(body, { status }) : Response.json(body, { status });
    },
  };
  return { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
}

function callGetLunchMenu(env: Record<string, unknown>, token = FULL_WITH_CLIENT) {
  return request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'get_lunch_menu', arguments: {} },
      }),
    },
    env as never,
  );
}

describe('backendToolError', () => {
  it('keeps every documented public code it is given', () => {
    for (const code of PUBLIC_TOOL_ERROR_CODES) {
      expect(backendToolError(400, { error: { code, message: 'x' } }).code).toBe(code);
    }
  });

  it('falls back by HTTP status when the backend code is unknown', () => {
    expect(backendToolError(403, { error: { code: 'SOMETHING_NEW', message: 'x' } }).code).toBe('FORBIDDEN');
    expect(backendToolError(404, { error: { code: 'lowercase_code' } }).code).toBe('NOT_FOUND');
  });

  it('normalises the internal aliases', () => {
    expect(backendToolError(500, { error: { code: 'INTERNAL_ERROR' } }).code).toBe('INTERNAL_SERVER_ERROR');
    expect(backendToolError(500, { error: { code: 'INTERNAL' } }).code).toBe('INTERNAL_SERVER_ERROR');
    expect(backendToolError(404, { error: { code: 'wrong_tenant' } }).code).toBe('WRONG_TENANT');
  });

  it('maps each status to its fallback code', () => {
    const cases: [number, string][] = [
      [400, 'VALIDATION_ERROR'],
      [402, 'SUBSCRIPTION_REQUIRED'],
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
      [409, 'CONFLICT'],
      [410, 'GONE'],
      [422, 'VALIDATION_ERROR'],
      [429, 'RATE_LIMITED'],
      [502, 'UPSTREAM_UNAVAILABLE'],
      [503, 'UPSTREAM_UNAVAILABLE'],
      [500, 'INTERNAL_SERVER_ERROR'],
      [418, 'BACKEND_ERROR'],
    ];
    for (const [status, code] of cases) {
      expect(backendToolError(status, null).code).toBe(code);
    }
  });

  it('accepts the older string error shape and a non-JSON body', () => {
    expect(backendToolError(422, { error: 'bad input' }).code).toBe('VALIDATION_ERROR');
    expect(backendToolError(502, 'upstream down <html>').code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('marks only the documented transient codes as retryable', () => {
    expect(backendToolError(429, null).retryable).toBe(true);
    expect(backendToolError(500, null).retryable).toBe(true);
    expect(backendToolError(409, null).retryable).toBe(false);
    expect(backendToolError(403, null).retryable).toBe(false);
  });

  it('uses fixed text unless the tool trusts the backend message', () => {
    const body = { error: { code: 'VALIDATION_ERROR', message: '0Xabc123: Pick a topping first.' } };
    expect(backendToolError(422, body).message).not.toContain('topping');
    expect(backendToolError(422, body, { trustBackendMessage: true }).message).toBe('Pick a topping first.');
  });

  it('never trusts a backend message for a non-validation code', () => {
    const body = { error: { code: 'NOT_FOUND', message: 'SQL: select * from users' } };
    const error = backendToolError(404, body, { trustBackendMessage: true });
    expect(error.message).not.toContain('SQL');
  });

  it('caps a trusted message at 500 characters', () => {
    const body = { error: { code: 'VALIDATION_ERROR', message: 'a'.repeat(900) } };
    expect(backendToolError(422, body, { trustBackendMessage: true }).message).toHaveLength(500);
  });

  it('never forwards backend details', () => {
    const body = { error: { code: 'VALIDATION_ERROR', message: 'x', details: { secret: 'leak-me' } } };
    expect(JSON.stringify(backendToolError(422, body, { trustBackendMessage: true }))).not.toContain('leak-me');
  });
});

describe('backend failures as tool results (#5073)', () => {
  it.each([
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [422, 'VALIDATION_ERROR'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL_SERVER_ERROR'],
  ])('backend %i is an HTTP 200 result with isError and code %s', async (status, code) => {
    const res = await callGetLunchMenu(envReturning(status, { success: false, error: { code: '', message: 'x' } }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown> & {
      result: { isError: boolean; structuredContent: { error: { code: string; retryable: boolean } } };
    };
    expect(json.error).toBeUndefined();
    expect(json.result.isError).toBe(true);
    expect(json.result.structuredContent.error.code).toBe(code);
  });

  it('keeps 401 a protocol error so the client re-authenticates', async () => {
    const res = await callGetLunchMenu(envReturning(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }));
    const json = (await res.json()) as { error?: { code: number }; result?: unknown };
    expect(json.error?.code).toBe(-32001);
    expect(json.result).toBeUndefined();
  });

  it('distinguishes 401 (protocol) from 404 (tool error NOT_FOUND)', async () => {
    const unauthorized = (await (
      await callGetLunchMenu(envReturning(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }))
    ).json()) as { error?: unknown };
    const notFound = (await (
      await callGetLunchMenu(envReturning(404, { error: { code: 'NOT_FOUND', message: 'x' } }))
    ).json()) as { result?: { isError?: boolean; structuredContent?: { error?: { code: string } } } };
    expect(unauthorized.error).toBeDefined();
    expect(notFound.result?.isError).toBe(true);
    expect(notFound.result?.structuredContent?.error?.code).toBe('NOT_FOUND');
  });

  it('a tool error never carries a backend message or stack text', async () => {
    const leaky = { error: { code: 'INTERNAL_SERVER_ERROR', message: 'D1_ERROR: table users at 10.0.0.4' } };
    const res = await callGetLunchMenu(envReturning(500, leaky));
    const text = await res.text();
    expect(text).not.toContain('D1_ERROR');
    expect(text).not.toContain('10.0.0.4');
  });

  it('an unsubscribed read is a SUBSCRIPTION_REQUIRED tool result, not a protocol error', async () => {
    const res = await callGetLunchMenu(TEST_ENV, TEST_TOKEN);
    const json = (await res.json()) as { error?: unknown };
    expect(json.error).toBeUndefined();
    expect(toolErrorOf(json).code).toBe('SUBSCRIPTION_REQUIRED');
    expect(toolErrorOf(json).message).toContain('portal');
  });

  it('sign_out stays reachable without a subscription', async () => {
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: { name: 'sign_out', arguments: {} },
        }),
      },
      TEST_ENV as never,
    );
    const json = (await res.json()) as { result?: { structuredContent?: { error?: { code: string } } } };
    expect(json.result?.structuredContent?.error?.code).not.toBe('SUBSCRIPTION_REQUIRED');
  });
});
