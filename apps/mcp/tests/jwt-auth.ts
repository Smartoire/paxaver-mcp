/**
 * Test auth helper: mints real ML-DSA-44 JWTs (and RS256 for the
 * retired-algorithm tests) and stubs the JWKS fetch.
 *
 * The worker validates tokens against `${iss}/.well-known/jwks.json` via
 * global fetch; the stub serves this keypair's public JWKs for the test
 * issuer — the ML-DSA-44 (AKP) key and the still-published RS256 key, as
 * the auth server's JWKS does. Backend calls still
 * go through the mocked service bindings, which resolve user context by
 * the JWT `sub` claim.
 *
 * Default claims mirror what the auth server mints for MCP clients: the
 * `paxaver-api` audience plus this environment's MCP resource audience, and
 * the `tools` scope.
 */

import { generateKeyPair, exportJWK, SignJWT, decodeJwt } from 'jose';
import { vi } from 'vitest';

const TEST_ISSUER = 'https://paxaver.dev/auth';

const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwk = await exportJWK(publicKey);
jwk.kid = 'test-key';
jwk.alg = 'RS256';
jwk.use = 'sig';

// Post-quantum signing key: the auth server signs access tokens with
// ML-DSA-44 only since the RS256 retirement (#4779), but its JWKS still
// publishes the RS256 key, so the mock JWKS keeps both.
const pq = await generateKeyPair('ML-DSA-44');
const pqJwk = await exportJWK(pq.publicKey);
pqJwk.kid = 'test-key-pq';
pqJwk.alg = 'ML-DSA-44';
pqJwk.use = 'sig';

const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  // Every region publishes the same key, as in production.
  const issuers = [TEST_ISSUER, 'https://paxaver.ca/auth', 'https://paxaver.com/auth', 'https://paxaver.mx/auth'];
  if (issuers.some((issuer) => url === `${issuer}/.well-known/jwks.json`)) {
    return new Response(JSON.stringify({ keys: [jwk, pqJwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return realFetch(input, init);
});

export async function makeToken(
  userId: string,
  issuer = TEST_ISSUER,
  {
    withExp = true,
    scope = 'openid tools',
    audience = ['paxaver-api', 'https://mcp.paxaver.dev/mcp'],
    clientId,
    alg = 'ML-DSA-44',
  }: {
    withExp?: boolean;
    scope?: string | null;
    audience?: string | string[];
    clientId?: string;
    alg?: 'RS256' | 'ML-DSA-44';
  } = {},
): Promise<string> {
  const claims: Record<string, unknown> = { tenant_id: 'user-ca' };
  if (scope) claims.scope = scope;
  if (clientId) claims.client_id = clientId;
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg, kid: alg === 'ML-DSA-44' ? 'test-key-pq' : 'test-key' })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt();
  if (withExp) jwt.setExpirationTime('1h');
  return jwt.sign(alg === 'ML-DSA-44' ? pq.privateKey : privateKey);
}

const BASE_CONTEXT = {
  email: 'test@paxaver.dev',
  schoolSlug: 'test-school',
  permissions: ['pac_cordinator'],
  isPlatformAdmin: false,
  studentIds: ['student-1'],
  country: 'ca' as const,
};

// userId -> AuthContext returned by the mocked /api/users/me/context.
const USER_CONTEXTS: Record<
  string,
  typeof BASE_CONTEXT & { userId: string; subscription?: unknown; childStudentId?: string | null }
> = {
  'user-1': { userId: 'user-1', ...BASE_CONTEXT },
  // Valid context — only the internal /verify check rejects this user,
  // simulating a revoked token with an otherwise-live account.
  'user-revoked': { userId: 'user-revoked', ...BASE_CONTEXT },
  'user-active': {
    userId: 'user-active',
    ...BASE_CONTEXT,
    subscription: { status: 'active', toolLevel: 'parent', expiry: '2099-07-31T00:00:00Z' },
  },
  'user-full': {
    userId: 'user-full',
    ...BASE_CONTEXT,
    subscription: { status: 'active', toolLevel: 'full', expiry: '2099-07-31T00:00:00Z' },
  },
  'user-event-coordinator': {
    userId: 'user-event-coordinator',
    ...BASE_CONTEXT,
    permissions: ['event_cordinator'],
    subscription: { status: 'active', toolLevel: 'full', expiry: '2099-07-31T00:00:00Z' },
  },
  'user-expired': {
    userId: 'user-expired',
    ...BASE_CONTEXT,
    subscription: { status: 'expired', toolLevel: 'parent', expiry: '2020-07-31T00:00:00Z' },
  },
  // Parent-issued read-only child credential (#3680): the backend narrows
  // /me/context to the bound student and reports childStudentId.
  'user-child': {
    userId: 'user-child',
    email: '',
    schoolSlug: 'test-school',
    permissions: [],
    isPlatformAdmin: false,
    studentIds: ['student-2'],
    childStudentId: 'student-2',
    country: 'ca' as const,
    subscription: { status: 'active', toolLevel: 'parent', expiry: '2099-07-31T00:00:00Z' },
  },
};

export const TEST_TOKEN = await makeToken('user-1');
export const REVOKED_TOKEN = await makeToken('user-revoked');
export const ACTIVE_TOKEN = await makeToken('user-active');
export const FULL_TOKEN = await makeToken('user-full');
export const EVENT_COORDINATOR_TOKEN = await makeToken('user-event-coordinator');
export const EXPIRED_TOKEN = await makeToken('user-expired');
export const CHILD_TOKEN = await makeToken('user-child');

// Records `${method} ${path}` for every mocked backend call so tests can
// assert which backend route a tool maps to.
export const backendCalls: string[] = [];

// Exported so tests can wrap it to observe the requests tools send.
export const mockBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    backendCalls.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/internal/auth/verify') {
      // Internal revocation check: sub 'user-revoked' simulates a revoked
      // token / deactivated client; everyone else verifies.
      const authHeader = req.headers.get('Authorization') || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const sub = decodeJwt(token).sub ?? '';
      if (sub === 'user-revoked') {
        return new Response(JSON.stringify({ error: 'invalid_token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ user_id: sub, tenant_id: 'user-ca' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.pathname === '/api/users/me/context') {
      const authHeader = req.headers.get('Authorization') || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const sub = decodeJwt(token).sub ?? '';
      const ctx = USER_CONTEXTS[sub];
      if (!ctx) {
        return new Response(JSON.stringify({ error: 'Invalid token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ data: ctx }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};

export const TEST_ENV = {
  JWT_SECRET: 'test-jwt-secret-for-vitest-only',
  // 'development' accepts the paxaver.dev issuer (see lib/regions.ts).
  ENVIRONMENT: 'development' as const,
  // Same as the top-level wrangler.jsonc vars: no INTERNAL_SERVICE_SECRET.
  REVOCATION_CHECK: 'skip' as const,
  ALLOWED_ORIGINS: 'http://localhost:5173',
  API_BASE_URL_CA: 'http://localhost:8787',
  API_BASE_URL_US: 'http://localhost:8787',
  API_BASE_URL_MX: 'http://localhost:8787',
  PAXAVER_API_CA: mockBackend,
  PAXAVER_API_US: mockBackend,
  PAXAVER_API_MX: mockBackend,
};
