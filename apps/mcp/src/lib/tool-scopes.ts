/**
 * Granted-scope checks for tools/list and tools/call (#5078).
 *
 * The backend enforces the same rule per route (#5077, `effectiveToolScopes`
 * in apps/backend/src/middleware/auth.ts). This module only decides what the
 * MCP server shows and refuses earlier, so a client is not offered a tool its
 * grant cannot run. The backend stays the authority.
 */

import { TOOL_REQUIRED_SCOPES, TOOL_SCOPE_VOCABULARY } from './tool-scopes.generated.js';

/** A token whose scopes are all in this set is a legacy `tools` grant (#5075 section 6). */
const LEGACY_GRANT_SCOPES: ReadonlySet<string> = new Set(['tools', 'openid', 'profile', 'email', 'offline_access']);

/**
 * The delegated scopes a token holds. A legacy `tools` token holds the whole
 * vocabulary until the sunset. Any other token holds the vocabulary entries it
 * names; an unknown scope grants nothing.
 */
export function effectiveToolScopes(granted: readonly string[]): ReadonlySet<string> {
  const set = new Set(granted);
  const legacy = [...set].every((scope) => LEGACY_GRANT_SCOPES.has(scope));
  if (set.has('tools') && legacy) return new Set(TOOL_SCOPE_VOCABULARY);
  return new Set(TOOL_SCOPE_VOCABULARY.filter((scope) => set.has(scope)));
}

/**
 * The scopes the token lacks for a tool. [] means the grant does not block it.
 * A nested list is an any-of group: one held scope satisfies it, and a token
 * with none of them is asked for the first one only.
 * null means the tool is not in the generated table: refuse it (fail closed).
 * A tool the backend publishes no route for is not blocked here; the backend
 * refuses those calls itself.
 */
export function missingToolScopes(tool: string, granted: readonly string[] | undefined): string[] | null {
  const required = Object.hasOwn(TOOL_REQUIRED_SCOPES, tool) ? TOOL_REQUIRED_SCOPES[tool] : undefined;
  if (required === undefined) return null;
  if (required === null) return [];
  const held = effectiveToolScopes(granted ?? []);
  return required.flatMap((entry) => {
    const anyOf = typeof entry === 'string' ? [entry] : entry;
    return anyOf.some((scope) => held.has(scope)) ? [] : anyOf.slice(0, 1);
  });
}
