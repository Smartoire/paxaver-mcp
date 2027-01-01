/**
 * Granted-scope gate for tools/list and tools/call (#5078). The generated
 * table must cover every tool, a read grant must list only read tools, and a
 * write with a read grant must get the step-up response before any backend call.
 */

import { describe, it, expect } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { makeToken, TEST_ENV, backendCalls } from './jwt-auth.js';
import { ALL_TOOLS } from '../src/schemas.js';
import { TOOL_REQUIRED_SCOPES, TOOL_SCOPE_VOCABULARY } from '../src/lib/tool-scopes.generated.js';
import { effectiveToolScopes, missingToolScopes } from '../src/lib/tool-scopes.js';

const READ_GRANT_TOKEN = await makeToken('user-full', undefined, { scope: 'openid tools lunch:read' });

function mcpPost(body: unknown, token: string) {
  return request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    },
    TEST_ENV,
  );
}

describe('effectiveToolScopes (mirrors the backend rule)', () => {
  it('a legacy tools grant holds every scope in the vocabulary', () => {
    expect([...effectiveToolScopes(['openid', 'tools'])].sort()).toEqual([...TOOL_SCOPE_VOCABULARY].sort());
  });

  it('a narrow grant holds only the scopes it names', () => {
    expect([...effectiveToolScopes(['tools', 'lunch:read'])]).toEqual(['lunch:read']);
  });

  it('an unknown scope grants nothing', () => {
    expect([...effectiveToolScopes(['tools', 'not-a-scope'])]).toEqual([]);
  });
});

describe('generated tool scope table', () => {
  it('has an entry for every tool the server advertises', () => {
    for (const tool of ALL_TOOLS) {
      expect(Object.hasOwn(TOOL_REQUIRED_SCOPES, tool.name), tool.name).toBe(true);
    }
  });

  it('has a backend route for every tool the server advertises (#6406)', () => {
    const unrouted = ALL_TOOLS.map((tool) => tool.name).filter((name) => TOOL_REQUIRED_SCOPES[name] === null);
    expect(unrouted).toEqual([]);
  });

  it('requires volunteer:write to decide a volunteer request (#6406)', () => {
    expect(TOOL_REQUIRED_SCOPES.decide_volunteer_request).toEqual(['volunteer:write']);
  });

  it('names only scopes from the vocabulary', () => {
    for (const [tool, scopes] of Object.entries(TOOL_REQUIRED_SCOPES)) {
      for (const scope of (scopes ?? []).flat()) {
        expect(TOOL_SCOPE_VOCABULARY, `${tool} -> ${scope}`).toContain(scope);
      }
    }
  });

  it('requires the write scope for a write and wallet:pay for a debit', () => {
    expect(missingToolScopes('create_lunch_order_draft', ['tools', 'lunch:read'])).toEqual(['lunch:write']);
    expect(missingToolScopes('pay_lunch_order_draft', ['tools', 'lunch:write'])).toEqual(['wallet:pay']);
    expect(missingToolScopes('change_lunch_order', ['tools', 'lunch:write'])).toEqual(['wallet:pay']);
    expect(missingToolScopes('get_lunch_menu', ['tools', 'lunch:read'])).toEqual([]);
  });

  it('accepts any scope of an any-of group and asks for the first one only (#5877)', () => {
    for (const scope of [
      'wallet:read',
      'wallet:pay',
      'events:write',
      'programs:write',
      'school.menu:write',
      'clubs:write',
    ]) {
      expect(missingToolScopes('get_confirmation_status', ['tools', scope]), scope).toEqual([]);
    }
    expect(missingToolScopes('get_confirmation_status', ['tools', 'lunch:read'])).toEqual(['wallet:read']);
  });

  it('does not block a tool with no backend route; the backend refuses it', () => {
    expect(missingToolScopes('get_meal_counts', ['tools'])).toEqual([]);
  });

  it('refuses a tool missing from the generated table (fail closed)', () => {
    expect(missingToolScopes('not_a_tool', ['tools', ...TOOL_SCOPE_VOCABULARY])).toBeNull();
  });
});

describe('tools/list and tools/call under a read grant', () => {
  it('lists only the read tools the grant covers', async () => {
    const res = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, READ_GRANT_TOKEN);
    const names = ((await res.json()) as unknown as { result: { tools: { name: string }[] } }).result.tools.map(
      (t) => t.name,
    );
    expect(names).toContain('get_lunch_menu');
    expect(names).toContain('list_my_lunch_orders');
    expect(names).not.toContain('create_lunch_order_draft');
    expect(names).not.toContain('register_for_event');
    for (const name of names) {
      expect(missingToolScopes(name, ['tools', 'lunch:read'])?.length, name).toBe(0);
    }
  });

  it('answers a write with the step-up response and makes no backend call', async () => {
    backendCalls.length = 0;
    const res = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'create_lunch_order_draft', arguments: { menu_item_id: 'm1', quantity: 1 } },
      },
      READ_GRANT_TOKEN,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get('WWW-Authenticate')).toContain('error="insufficient_scope"');
    expect(res.headers.get('WWW-Authenticate')).toContain('scope="lunch:write"');
    const body = (await res.json()) as unknown as { error: { message: string } };
    expect(body.error.message).toContain('lunch:write');
    expect(backendCalls.filter((c) => !c.includes('/api/users/me/context'))).toEqual([]);
  });

  it('advertises the narrow scopes in protected-resource metadata', async () => {
    const res = await request(
      app,
      'https://mcp.paxaver.test/.well-known/oauth-protected-resource/mcp',
      { method: 'GET' },
      TEST_ENV,
    );
    const body = (await res.json()) as unknown as { scopes_supported: string[] };
    expect(body.scopes_supported).toContain('tools');
    expect(body.scopes_supported).toContain('lunch:write');
    expect(body.scopes_supported).toContain('wallet:pay');
  });
});
