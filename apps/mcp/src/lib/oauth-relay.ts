/**
 * Shared helpers for the regional OAuth routers (MCP and Alexa). A router
 * sends a request to one region, reads the answer, and relays it to the
 * client. Every refresh_token in a success answer gets its region tag
 * (`<region>.<token>`), so the next refresh goes to the same region.
 */

import type { McpCountry } from '../env.js';

export const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function oauthError(error: string, status = 400): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export interface RegionResult {
  status: number;
  body: string;
  headers: Headers;
}

/** The OAuth `error` code of a 4xx answer, or null. */
export function errorCode(result: RegionResult): string | null {
  if (result.status < 400 || result.status >= 500) return null;
  try {
    const error = (JSON.parse(result.body) as { error?: unknown }).error;
    return typeof error === 'string' ? error : null;
  } catch {
    return null;
  }
}

export function isInvalidGrant(result: RegionResult): boolean {
  return result.status === 400 && errorCode(result) === 'invalid_grant';
}

/** A region that did not answer (a 5xx or 429). The grant may live there. */
export function isTransient(result: RegionResult): boolean {
  return result.status >= 500 || result.status === 429;
}

/** Relay a regional answer. Tag a refresh_token in a success response with its region. */
export function relay(result: RegionResult, region: McpCountry): Response {
  const headers = new Headers(NO_STORE);
  headers.set('Content-Type', result.headers.get('Content-Type') ?? 'application/json');
  const wwwAuthenticate = result.headers.get('WWW-Authenticate');
  if (wwwAuthenticate) headers.set('WWW-Authenticate', wwwAuthenticate);

  let body = result.body;
  if (result.status === 200) {
    try {
      const json = JSON.parse(body) as Record<string, unknown>;
      if (typeof json.refresh_token === 'string' && json.refresh_token) {
        json.refresh_token = `${region}.${json.refresh_token}`;
        body = JSON.stringify(json);
        headers.set('Content-Type', 'application/json');
      }
    } catch {
      // Not JSON: pass it through unchanged.
    }
  }
  return new Response(body, { status: result.status, headers });
}

/** Largest client registration or token body the routers forward. */
export const MAX_OAUTH_BODY_BYTES = 8 * 1024;

/** Largest body accepted on /mcp and /alexa. Both read it before they know the caller. */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * Read a request body of at most `max` bytes, or return null when it is
 * larger. Content-Length can be absent or false, so the bytes are counted as
 * they arrive and the read stops at the cap.
 */
export async function readBodyCapped(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('Content-Length') ?? 0) > max) return null;
  if (!request.body) return new Uint8Array();

  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * True when the caller's client IP has used up the limiter's budget. No
 * binding (local runs, tests) means no limit.
 */
export async function overRateLimit(limiter: RateLimit | undefined, request: Request): Promise<boolean> {
  if (!limiter) return false;
  const { success } = await limiter.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'unknown' });
  return !success;
}
