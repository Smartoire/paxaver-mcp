/**
 * Request body limits and rate limits on the anonymous routes (#5870).
 * An oversized body is refused before it is parsed, before authentication,
 * and before any region is called.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from './request.js';
import app from '../src/index.js';
import { MAX_BODY_BYTES, MAX_OAUTH_BODY_BYTES } from '../src/lib/oauth-relay.js';

const regionCall = vi.fn(async () => Response.json({ ok: true }));
vi.stubGlobal('fetch', regionCall);
const binding = { fetch: regionCall } as unknown as Fetcher;

const PROD_ENV = {
  ALLOWED_ORIGINS: '',
  ENVIRONMENT: 'production',
  API_BASE_URL_CA: 'https://paxaver.ca',
  API_BASE_URL_US: 'https://paxaver.com',
  API_BASE_URL_MX: 'https://paxaver.mx',
  PAXAVER_API_CA: binding,
  PAXAVER_API_US: binding,
  PAXAVER_API_MX: binding,
  INTERNAL_SERVICE_SECRET: 'internal-test-secret',
};

const FORM = 'application/x-www-form-urlencoded';
const JSON_TYPE = 'application/json';

beforeEach(() => regionCall.mockClear());

/** A body with no Content-Length. Counts the chunks that the server pulls. */
function chunked(chunks: number, size: number) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulled === chunks) return controller.close();
        state.pulled++;
        controller.enqueue(new Uint8Array(size).fill(0x61));
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

describe.each([
  ['/oauth/register', JSON_TYPE, MAX_OAUTH_BODY_BYTES],
  ['/oauth/token', FORM, MAX_OAUTH_BODY_BYTES],
  ['/oauth/revoke', FORM, MAX_OAUTH_BODY_BYTES],
  ['/alexa/token', FORM, MAX_OAUTH_BODY_BYTES],
  ['/alexa', JSON_TYPE, MAX_BODY_BYTES],
  ['/mcp', JSON_TYPE, MAX_BODY_BYTES],
  ['/', JSON_TYPE, MAX_BODY_BYTES],
])('body limit on POST %s', (path, contentType, max) => {
  it('refuses a declared Content-Length over the cap without reading the body', async () => {
    const { stream, state } = chunked(1, 10);
    const res = await request(
      app,
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': contentType, 'Content-Length': String(max + 1) },
        body: stream,
        duplex: 'half',
      } as RequestInit,
      PROD_ENV,
    );
    expect(res.status).toBe(413);
    expect(state.pulled).toBe(0);
    expect(regionCall).not.toHaveBeenCalled();
  });

  it('stops reading a body without Content-Length once it passes the cap', async () => {
    const { stream, state } = chunked(20, max / 2);
    const res = await request(
      app,
      path,
      { method: 'POST', headers: { 'Content-Type': contentType }, body: stream, duplex: 'half' } as RequestInit,
      PROD_ENV,
    );
    expect(res.status).toBe(413);
    expect(state).toEqual({ pulled: 3, cancelled: true });
    expect(regionCall).not.toHaveBeenCalled();
  });

  it('does not answer 413 to a body of exactly the cap', async () => {
    const res = await request(
      app,
      path,
      { method: 'POST', headers: { 'Content-Type': contentType }, body: 'a'.repeat(max) },
      PROD_ENV,
    );
    expect(res.status).not.toBe(413);
  });
});

describe('POST /mcp body handling', () => {
  function post(body: BodyInit) {
    return request(
      app,
      '/mcp',
      { method: 'POST', headers: { 'Content-Type': JSON_TYPE }, body, duplex: 'half' } as RequestInit,
      PROD_ENV,
    );
  }

  it('answers an oversized body with a JSON-RPC error and the security headers', async () => {
    const res = await post('a'.repeat(MAX_BODY_BYTES + 1));
    expect(res.status).toBe(413);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
  });

  it('parses a body that splits a multi-byte character across chunks', async () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ jsonrpc: '2.0', id: 'é', method: 'initialize', params: {} }),
    );
    const split = bytes.indexOf(0xc3) + 1;
    const res = await post(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          controller.close();
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: 'é' });
  });
});

describe.each([
  ['/oauth/revoke', 'token=opaque'],
  ['/alexa/token', 'grant_type=refresh_token&refresh_token=ca.rt'],
])('rate limit on POST %s', (path, body) => {
  function post(success: boolean) {
    const limiter = { limit: vi.fn(async () => ({ success })) };
    const res = request(
      app,
      path,
      { method: 'POST', headers: { 'Content-Type': FORM, 'CF-Connecting-IP': '203.0.113.7' }, body },
      { ...PROD_ENV, TOKEN_RATE_LIMITER: limiter },
    );
    return { limiter, res };
  }

  it('answers 429 with no-store and calls no region over the limit', async () => {
    const { limiter, res } = post(false);
    expect((await res).status).toBe(429);
    expect((await res).headers.get('Cache-Control')).toBe('no-store');
    expect(await (await res).json()).toEqual({ error: 'temporarily_unavailable' });
    expect(limiter.limit).toHaveBeenCalledWith({ key: '203.0.113.7' });
    expect(regionCall).not.toHaveBeenCalled();
  });

  it('forwards the request under the limit', async () => {
    const { res } = post(true);
    expect((await res).status).toBe(200);
    expect(regionCall).toHaveBeenCalled();
  });
});
