/**
 * OAuth access-token validation for incoming MCP requests.
 *
 * Validates ML-DSA-44 JWTs from the environment's regional
 * authorization servers via JWKS. Production accepts paxaver.ca/auth,
 * paxaver.com/auth and paxaver.mx/auth; development and staging accept
 * paxaver.dev/auth. The JWT `iss` claim must be one of these issuers
 * (see lib/regions.ts), the `aud` claim must carry this environment's MCP
 * resource audience, and the `scope` claim must include `tools`.
 *
 * User context (permissions, schoolSlug, studentIds, country) is loaded
 * from the backend via the service-binding API client. The user's region
 * is the region of the verified issuer. It routes every call to the
 * correct regional backend.
 */

import { jwtVerify, createRemoteJWKSet, decodeJwt, errors as joseErrors } from 'jose';
import type { Env, AuthContext, McpCountry } from '../env.js';
import { callPaxaverApi, verifyAccessToken } from '../api/client.js';
import { regionFromIssuer } from '../lib/regions.js';

export interface AuthResult {
  ok: boolean;
  status: number;
  context?: AuthContext;
  error?: { code: string; message: string };
  wwwAuthenticate?: string;
}

// Warn once per isolate when INTERNAL_SERVICE_SECRET is missing — avoids
// per-request log spam.
let warnedNoSecret = false;
function warnNoSecret(env: Env): void {
  if (!warnedNoSecret) {
    warnedNoSecret = true;
    if (env.REVOCATION_CHECK === 'skip') {
      console.warn('[auth] INTERNAL_SERVICE_SECRET unset — token revocation check inactive (REVOCATION_CHECK=skip)');
    } else {
      console.error('[auth] INTERNAL_SERVICE_SECRET unset — authenticated requests fail closed with 503');
    }
  }
}

/**
 * True when the revocation check cannot run and the request must fail closed.
 * Only the explicit REVOCATION_CHECK=skip opt-in (local dev, Docker self-host)
 * allows a missing secret; it is never set for the deployed environments.
 */
export function revocationCheckUnavailable(env: Env): boolean {
  return !env.INTERNAL_SERVICE_SECRET && env.REVOCATION_CHECK !== 'skip';
}

const AUTH_UNAVAILABLE: AuthResult = {
  ok: false,
  status: 503,
  error: { code: 'AUTH_UNAVAILABLE', message: 'Auth verification unavailable' },
};

// jose errors that mean the token itself failed verification. Every other
// throw in the verify block — a JWKS fetch/parse failure or a backend
// transport error — means auth could not run and fails closed with 503.
// A `kid` the issuer does not publish (JWKSNoMatchingKey) is a bad token,
// not an outage, so it stays 401. JWKSMultipleMatchingKeys means the issuer
// published a bad JWKS, so it is treated as an outage (503).
function isInvalidTokenError(err: unknown): boolean {
  return (
    err instanceof joseErrors.JWTInvalid ||
    err instanceof joseErrors.JWTExpired ||
    err instanceof joseErrors.JWTClaimValidationFailed ||
    err instanceof joseErrors.JWSInvalid ||
    err instanceof joseErrors.JWSSignatureVerificationFailed ||
    err instanceof joseErrors.JWKSNoMatchingKey ||
    err instanceof joseErrors.JOSEAlgNotAllowed ||
    err instanceof joseErrors.JOSENotSupported
  );
}

type VerifyOutcome = 'active' | 'revoked' | 'unavailable';

// Calls /internal/auth/verify. 401/403 is a definitive "inactive" answer.
// Any other non-2xx or a transport error is retried once, then reported as
// unavailable so the caller fails closed with 503.
async function checkRevocation(env: Env, country: McpCountry, token: string): Promise<VerifyOutcome> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await verifyAccessToken(env, country, token);
      if (res.ok) return 'active';
      if (res.status === 401 || res.status === 403) {
        console.error(`[auth] token revocation check rejected (status ${res.status})`);
        return 'revoked';
      }
      console.error(`[auth] internal token verify error (status ${res.status})`);
    } catch (err) {
      console.error('[auth] internal token verify failed:', err instanceof Error ? err.message : String(err));
    }
  }
  return 'unavailable';
}

// The resource audience the auth server mints for MCP clients of this
// environment: the canonical MCP endpoint, not the request origin. A
// request-derived audience would reject the Docker self-host and local dev,
// which serve localhost with real environment tokens.
const MCP_AUDIENCE: Record<Env['ENVIRONMENT'], string> = {
  production: 'https://mcp.paxaver.com/mcp',
  staging: 'https://mcp.paxaver.dev/mcp',
  development: 'https://mcp.paxaver.dev/mcp',
};

// ponytail: one JWKS per issuer, cached in a Map. Enough for 3 regional issuers.
// Upgrade path: use a KV-backed JWKS cache for long-lived isolates.
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    jwksCache.set(issuer, jwks);
  }
  return jwks;
}

// Approved roles at every school the caller belongs to (#5730). Older
// backends omit the field (undefined -> tools/list falls back to the
// active-school permissions); a present field keeps only string-array
// values so a malformed payload cannot widen visibility.
function normalizeSchoolPermissions(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [slug, perms] of Object.entries(value)) {
    if (Array.isArray(perms)) out[slug] = perms.filter((p): p is string => typeof p === 'string');
  }
  return out;
}

export async function authenticateRequest(
  env: Env,
  authHeader: string | undefined,
  origin: string,
): Promise<AuthResult> {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;

  if (!token) {
    return {
      ok: false,
      status: 401,
      error: { code: 'UNAUTHORIZED', message: 'Authorization required' },
      wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    };
  }

  // --- Signed-JWT path (ML-DSA-44 via JWKS) ---
  // Peek at the unverified payload to get the issuer. Only an issuer of this
  // environment passes; an unknown issuer gets a 401 before any backend call.
  // All regions publish the same key, so the signed `iss` claim (not the
  // key) identifies the token's region.
  let issuer: string | undefined;
  try {
    const unverified = decodeJwt(token);
    issuer = typeof unverified.iss === 'string' ? unverified.iss : undefined;
  } catch {
    // Malformed JWT — fall through to the 401 below.
  }

  const country = regionFromIssuer(env, issuer);
  if (issuer && country) {
    const jwks = getJwks(issuer);
    try {
      // The auth server mints this environment's MCP resource audience and
      // the `tools` scope on every MCP client token; a token without them
      // predates that guarantee and gets a 401 — the client refreshes once
      // and recovers.
      const { payload } = await jwtVerify(token, jwks, {
        // The auth servers sign access tokens with ML-DSA-44 only —
        // RS256 was retired with the signing-algorithm switch (#4779),
        // so an RS256 token falls through to the 401 below and the
        // connector re-authenticates. Every other algorithm is refused.
        algorithms: ['ML-DSA-44'],
        issuer,
        audience: MCP_AUDIENCE[env.ENVIRONMENT],
        requiredClaims: ['exp'],
      });

      const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
      if (!scopes.includes('tools')) {
        return {
          ok: false,
          status: 401,
          error: { code: 'INSUFFICIENT_SCOPE', message: 'Token is missing the required tools scope' },
          wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", error="insufficient_scope", scope="tools"`,
        };
      }

      if (payload.sub) {
        // Revocation check + context load run in parallel — the context hop
        // already exists per request, so the verify call adds ~no latency.
        // JWKS only proves signature+expiry; MCP token lifetime is set in
        // paxaver packages/auth token-signing, so a revoked token (deactivated
        // client, revoked session) must be rejected here.
        //
        // Fail closed: a missing INTERNAL_SERVICE_SECRET or an
        // unreachable verify endpoint gives 503. Only REVOCATION_CHECK=skip
        // skips the check when the secret is unset.
        if (!env.INTERNAL_SERVICE_SECRET) {
          warnNoSecret(env);
          if (revocationCheckUnavailable(env)) return AUTH_UNAVAILABLE;
        }
        const verifyPromise: Promise<VerifyOutcome> = env.INTERNAL_SERVICE_SECRET
          ? checkRevocation(env, country, token)
          : Promise.resolve('active');
        const [verifyOutcome, result] = await Promise.all([
          verifyPromise,
          callPaxaverApi(
            env,
            {
              userId: payload.sub,
              email: '',
              schoolSlug: '',
              permissions: [],
              isPlatformAdmin: false,
              studentIds: [],
              country,
              userToken: token,
            },
            { method: 'GET', path: '/api/users/me/context' },
          ),
        ]);

        if (verifyOutcome === 'unavailable') return AUTH_UNAVAILABLE;
        if (verifyOutcome === 'revoked') {
          return {
            ok: false,
            status: 401,
            error: { code: 'INVALID_TOKEN', message: 'Token has been revoked or user no longer exists' },
            wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          };
        }

        if (!result.ok || !result.data) {
          // A 5xx or 429 from the context call is a backend outage, not a
          // verdict on the token — fail closed 503 so clients retry
          // instead of signing the user out.
          if (result.status >= 500 || result.status === 429) {
            console.error(`[auth] user context call failed (status ${result.status})`);
            return AUTH_UNAVAILABLE;
          }
          return {
            ok: false,
            status: 401,
            error: { code: 'INVALID_TOKEN', message: 'Token has been revoked or user no longer exists' },
            wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          };
        }

        const ctx = (result.data as { data?: AuthContext })?.data ?? (result.data as AuthContext);
        if (!ctx.userId) {
          return {
            ok: false,
            status: 401,
            error: { code: 'INVALID_TOKEN', message: 'Token has been revoked or user no longer exists' },
            wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          };
        }
        if (!ctx.country) ctx.country = country;
        // Older backends omit the school lists: fall back to the active school.
        ctx.schoolSlugs = Array.isArray(ctx.schoolSlugs) ? ctx.schoolSlugs : ctx.schoolSlug ? [ctx.schoolSlug] : [];
        ctx.studentSchools = ctx.studentSchools ?? {};
        ctx.schoolPermissions = normalizeSchoolPermissions(ctx.schoolPermissions);
        // Child assistant credential (#3680): /me/context narrows
        // studentIds/permissions and reports childStudentId; the JWT
        // student_link claim is the same signal one hop earlier. Either
        // marks the request read-only-child — fail closed when they
        // disagree by treating the token as a child credential.
        const childStudentId = typeof ctx.childStudentId === 'string' && ctx.childStudentId ? ctx.childStudentId : null;
        const studentLink = (payload as Record<string, unknown>).student_link;
        ctx.childStudentId = childStudentId;
        ctx.assistantMode = childStudentId || (typeof studentLink === 'string' && studentLink) ? 'child' : 'parent';
        ctx.userToken = token;
        const clientId = (payload as Record<string, unknown>).client_id;
        ctx.clientId = typeof clientId === 'string' ? clientId : undefined;
        ctx.grantedScopes = scopes;
        return { ok: true, status: 200, context: ctx };
      }
    } catch (err) {
      // Only a jose JWT/JWS failure means the token itself is bad — fall
      // through to the 401 below. A JWKS fetch/parse failure or a backend
      // transport error means verification could not run.
      if (!isInvalidTokenError(err)) {
        console.error('[auth] token verification unavailable:', err instanceof Error ? err.message : String(err));
        return AUTH_UNAVAILABLE;
      }
    }
  }

  return {
    ok: false,
    status: 401,
    error: { code: 'INVALID_TOKEN', message: 'Invalid or expired token' },
    wwwAuthenticate: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  };
}
