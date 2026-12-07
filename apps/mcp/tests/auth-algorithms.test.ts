/**
 * Access-token algorithm policy tests: auth/validate.ts accepts
 * ML-DSA-44 only — the algorithm the regional auth servers sign with
 * since the RS256 retirement (#4779). Every other algorithm — RS256,
 * unsigned `none`, symmetric HS*, and asymmetric algorithms the issuer
 * does not publish — gets a 401 with the re-auth challenge. The mock
 * JWKS (jwt-auth.ts) serves a real ML-DSA-44 AKP key next to the
 * still-published RS256 key.
 */

import { describe, expect, it } from 'vitest';
import { generateKeyPair, SignJWT } from 'jose';
import { authenticateRequest } from '../src/auth/validate.js';
import type { Env } from '../src/env.js';
import { TEST_ENV, makeToken } from './jwt-auth.js';

const env = { ...TEST_ENV } as unknown as Env;
const ORIGIN = 'https://mcp.paxaver.dev';
const ISSUER = 'https://paxaver.dev/auth';
const AUDIENCE = ['paxaver-api', 'https://mcp.paxaver.dev/mcp'];

const CLAIMS = { tenant_id: 'user-ca', scope: 'openid tools' };

async function authenticate(token: string) {
  return authenticateRequest(env, `Bearer ${token}`, ORIGIN);
}

async function forgedToken(alg: string, key: Parameters<SignJWT['sign']>[0], kid: string): Promise<string> {
  return new SignJWT(CLAIMS)
    .setProtectedHeader({ alg, kid })
    .setSubject('user-1')
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

describe('access-token algorithms', () => {
  it('accepts an ML-DSA-44 token signed by the published AKP key', async () => {
    const token = await makeToken('user-1', undefined, { alg: 'ML-DSA-44' });
    const result = await authenticate(token);

    expect(result.ok).toBe(true);
    expect(result.context?.userId).toBe('user-1');
  });

  it('refuses a well-formed RS256 token and challenges for re-auth', async () => {
    // Signed by the still-published RS256 key: the refusal is the
    // algorithm policy, not a bad signature. The 401 carries the
    // WWW-Authenticate challenge that starts the connector's OAuth
    // re-auth — never a 500.
    const token = await makeToken('user-1', undefined, { alg: 'RS256' });
    const result = await authenticate(token);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error?.code).toBe('INVALID_TOKEN');
    expect(result.wwwAuthenticate).toContain('Bearer resource_metadata=');
  });

  it('refuses an unsigned (alg none) token', async () => {
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      ...CLAIMS,
      sub: 'user-1',
      iss: ISSUER,
      aud: AUDIENCE,
      iat: now,
      exp: now + 3600,
    })}.`;
    const result = await authenticate(token);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error?.code).toBe('INVALID_TOKEN');
  });

  it('refuses an HS256 token', async () => {
    const token = await forgedToken('HS256', new TextEncoder().encode('hs256-test-secret'), 'test-key');
    const result = await authenticate(token);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error?.code).toBe('INVALID_TOKEN');
  });

  it('refuses an ES256 token', async () => {
    const { privateKey } = await generateKeyPair('ES256');
    const token = await forgedToken('ES256', privateKey, 'test-key');
    const result = await authenticate(token);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error?.code).toBe('INVALID_TOKEN');
  });

  it('refuses an ML-DSA-44 token whose signature does not verify', async () => {
    // Signed by a different ML-DSA-44 key but wearing the published kid.
    const { privateKey } = await generateKeyPair('ML-DSA-44');
    const token = await forgedToken('ML-DSA-44', privateKey, 'test-key-pq');
    const result = await authenticate(token);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(result.error?.code).toBe('INVALID_TOKEN');
  });
});
