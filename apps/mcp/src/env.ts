/**
 * Paxaver MCP server environment bindings.
 *
 * Service bindings (configured in wrangler.jsonc):
 *   - PAXAVER_API_CA        — Fetch interface to the CA Paxaver backend worker.
 *   - PAXAVER_API_US        — Fetch interface to the US Paxaver backend worker.
 *   - PAXAVER_API_MX        — Fetch interface to the MX Paxaver backend worker.
 *
 * The MCP server routes to the correct regional backend based on the
 * region of the verified JWT issuer (see lib/regions.ts).
 *
 * No D1 binding. The MCP server never touches the database directly.
 */

export interface Env {
  // --- Cloudflare service bindings to regional backends ---
  PAXAVER_API_CA?: Fetcher;
  PAXAVER_API_US?: Fetcher;
  PAXAVER_API_MX?: Fetcher;

  // --- Public vars (wrangler.jsonc) ---
  ENVIRONMENT: 'development' | 'staging' | 'production';
  ALLOWED_ORIGINS: string;
  API_BASE_URL_CA: string;
  API_BASE_URL_US: string;
  API_BASE_URL_MX: string;

  /**
   * Shared secret for internal service-binding endpoints
   * (GET /internal/auth/verify — token revocation check). Unset fails
   * closed (503) unless REVOCATION_CHECK is 'skip'.
   */
  INTERNAL_SERVICE_SECRET?: string;

  /**
   * 'skip' allows a missing INTERNAL_SERVICE_SECRET and skips the revocation
   * check. Set only in the top-level (local) wrangler.jsonc vars and the
   * Dockerfile, never in env.staging or env.production.
   */
  REVOCATION_CHECK?: 'skip';

  /**
   * '1' allows unauthenticated initialize and list methods (tool, prompt and
   * resource metadata), but only when ENVIRONMENT is 'development'. The stdio
   * bridge (scripts/stdio-bridge.mjs) sets it for registry inspectors. Never
   * set in env.staging or env.production.
   */
  ANONYMOUS_DISCOVERY?: string;

  /**
   * Alexa skill id (`amzn1.ask.skill.…`). Requests to POST /alexa must carry
   * this application id. Required in staging/production: unset fails closed.
   */
  ALEXA_SKILL_ID?: string;

  /**
   * Per-client-IP limits on POST /register and /oauth/register (fan-out to
   * every region) and on the token routes: POST /oauth/token, /oauth/revoke
   * and /alexa/token share TOKEN_RATE_LIMITER. Declared per environment in
   * wrangler.jsonc; unset means no limit (local runs and tests).
   */
  REGISTER_RATE_LIMITER?: RateLimit;
  TOKEN_RATE_LIMITER?: RateLimit;

  /**
   * Per-client-IP limit on anonymous public tools/call (#5450): the only
   * tools/call surface reachable without a token. Declared per environment
   * in wrangler.jsonc; unset means no limit (local runs and tests).
   */
  PUBLIC_TOOL_RATE_LIMITER?: RateLimit;

  /** Git SHA injected by the deploy command (--var); exposed on /health. */
  COMMIT_SHA?: string;

  /** Set during ChatGPT app submission to prove domain ownership. */
  OPENAI_APPS_CHALLENGE?: string;
}

export type McpCountry = 'ca' | 'us' | 'mx';

export interface AuthContext {
  userId: string;
  email: string;
  schoolSlug: string;
  permissions: string[];
  isPlatformAdmin: boolean;
  studentIds: string[];
  /** Slugs of every school the caller belongs to (from /me/context). */
  schoolSlugs?: string[];
  /** Student id to school slug, for the caller's own students (from /me/context). */
  studentSchools?: Record<string, string>;
  /**
   * Approved permission names per school slug (from /me/context
   * schoolPermissions, #5730). Absent on older backends — tools/list
   * visibility then falls back to `permissions` (the active school).
   * Never sent for child credentials.
   */
  schoolPermissions?: Record<string, string[]>;
  country: McpCountry;
  /**
   * 'child' when the verified token is a parent-issued read-only child
   * assistant credential (#3680); 'parent' for the account holder.
   */
  assistantMode?: 'parent' | 'child';
  /** Student id a child credential is bound to; null/absent for parents. */
  childStudentId?: string | null;
  /** Original OAuth access token, used to call the Paxaver backend. */
  userToken?: string;
  /** OAuth client id from the verified token's client_id claim (#5093 log line). */
  clientId?: string;
  /** Scopes from the verified token's scope claim; gates tools/list and tools/call (#5078). */
  grantedScopes?: string[];
  /** Subscription status from the backend (undefined or null if none). */
  subscription?: {
    status: 'active' | 'expired' | 'none';
    toolLevel: string | null;
    expiry: string | null;
  } | null;
}

export type AppVariables = AuthContext & {
  sessionId?: string;
  /** Origin of this request, for the step-up WWW-Authenticate header (#5078). */
  resourceOrigin?: string;
  correlationId: string;
  /** True when the request passed the anonymous discovery gate (no token). */
  anonymousDiscovery?: boolean;
  subscription?: AuthContext['subscription'] | null;
};
