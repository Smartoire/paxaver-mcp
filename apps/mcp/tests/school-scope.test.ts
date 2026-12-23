/**
 * School-scoped role checks (#4128). A role-gated tool is authorized for the
 * school it acts on (school_slug, else the active school), not for the
 * active school alone. The backend stub resolves /me/context per school,
 * as the real backend does with ?schoolSlug.
 */

import { describe, it, expect } from 'vitest';
import { decodeJwt } from 'jose';
import app from '../src/index.js';
import { request } from './request.js';
import { makeToken, mockBackend, TEST_ENV } from './jwt-auth.js';
import { toolErrorOf } from './tool-result.js';

// user -> school -> permissions at that school
const ROLES: Record<string, Record<string, string[]>> = {
  // Coordinator at school-b only; her active school (school-a) has no role.
  'user-coord': { 'school-a': [], 'school-b': ['pac_cordinator'] },
  // Coordinator with no active school at all.
  'user-coord-null': { 'school-b': ['pac_cordinator'] },
  // Coordinator whose active school is the PAC school.
  'user-coord-own': { 'school-b': ['pac_cordinator'] },
  // Same as user-coord, but the backend predates schoolPermissions (#5730).
  'user-coord-legacy': { 'school-a': [], 'school-b': ['pac_cordinator'] },
  // Parent at school-b: a member with no coordinator role.
  'user-parent': { 'school-b': [] },
  // Pending role only: the backend reports no approved permissions.
  'user-pending': { 'school-a': [] },
};
const ACTIVE: Record<string, string> = {
  'user-coord': 'school-a',
  'user-coord-null': '',
  'user-coord-own': 'school-b',
  'user-coord-legacy': 'school-a',
  'user-parent': 'school-b',
  'user-pending': 'school-a',
};
// Backends before #5730 omit the schoolPermissions field entirely.
const LEGACY_BACKEND = new Set(['user-coord-legacy']);

const backendRequests: { method: string; path: string; schoolSlug: string | null; body?: unknown }[] = [];
const scopedContextLookups: string[] = [];

function contextFor(sub: string, schoolQuery: string | null) {
  const active = ACTIVE[sub] ?? '';
  const school = schoolQuery || active;
  const ctx: Record<string, unknown> = {
    userId: sub,
    email: 'test@paxaver.dev',
    schoolSlug: school,
    permissions: ROLES[sub]?.[school] ?? [],
    isPlatformAdmin: false,
    studentIds: [],
    country: 'ca',
    subscription: { status: 'active', toolLevel: 'full', expiry: '2099-07-31T00:00:00Z' },
  };
  if (!LEGACY_BACKEND.has(sub)) {
    // Approved roles per school; the backend omits schools with none.
    ctx.schoolPermissions = Object.fromEntries(
      Object.entries(ROLES[sub] ?? {})
        .filter(([, perms]) => perms.length > 0)
        .map(([slug, perms]) => [slug, [...perms]]),
    );
  }
  return ctx;
}

const schoolBackend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    const url = new URL(req.url);
    const schoolSlug = url.searchParams.get('schoolSlug');
    if (url.pathname === '/api/users/me/context') {
      if (schoolSlug) scopedContextLookups.push(schoolSlug);
      const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
      const sub = decodeJwt(token).sub ?? '';
      if (!ROLES[sub]) return mockBackend.fetch(req);
      return Response.json({ data: contextFor(sub, schoolSlug) });
    }
    const body =
      req.method === 'POST' || req.method === 'PATCH'
        ? await req
            .clone()
            .json()
            .catch(() => undefined)
        : undefined;
    backendRequests.push({ method: req.method, path: url.pathname, schoolSlug, body });
    return Response.json({ data: { ok: true } });
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: schoolBackend };

async function callCreateEvent(sub: string, args: Record<string, unknown>) {
  return callTool(sub, 'create_school_event', { name: 'Bake sale', event_date: '2026-12-10', ...args });
}

async function callTool(sub: string, name: string, args: Record<string, unknown>) {
  backendRequests.length = 0;
  scopedContextLookups.length = 0;
  const token = await makeToken(sub);
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    },
    ENV,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { result?: unknown; error?: { code: number; message: string } };
}

describe('role-gated tools check the target school (#4128)', () => {
  it('coordinator acting on her own school (not the active one) is allowed', async () => {
    const json = await callCreateEvent('user-coord', { school_slug: 'school-b' });
    expect(json.error).toBeUndefined();
    expect(json.result).toBeDefined();
  });

  it('the target school role comes from the auth context: no extra scoped context call', async () => {
    const json = await callCreateEvent('user-coord', { school_slug: 'school-b' });
    expect(json.error).toBeUndefined();
    expect(scopedContextLookups).toEqual([]);
  });

  it('a school absent from schoolPermissions is refused with no extra scoped context call', async () => {
    const json = await callCreateEvent('user-coord', { school_slug: 'school-c' });
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(scopedContextLookups).toEqual([]);
  });

  it('a backend without schoolPermissions still makes the scoped context call', async () => {
    await callCreateEvent('user-coord-legacy', { school_slug: 'school-b' });
    expect(scopedContextLookups).toEqual(['school-b']);
  });

  it('the backend write is sent for that school, with the school in the query and body', async () => {
    await callCreateEvent('user-coord', { school_slug: 'school-b' });
    const create = backendRequests.find((r) => r.method === 'POST' && r.path === '/api/events');
    expect(create?.schoolSlug).toBe('school-b');
    expect((create?.body as { schoolSlug?: string })?.schoolSlug).toBe('school-b');
  });

  it('without school_slug, the active school decides: no role there, so refused with a pointer to school_slug', async () => {
    const json = await callCreateEvent('user-coord', {});
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(toolErrorOf(json).message).toContain('school_slug');
    expect(backendRequests.some((r) => r.path === '/api/events')).toBe(false);
  });

  it('a school where the caller has no membership is refused before any write', async () => {
    const json = await callCreateEvent('user-coord', { school_slug: 'school-c' });
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(backendRequests.some((r) => r.path === '/api/events')).toBe(false);
  });

  it('a parent (member without the coordinator role) is refused at her school', async () => {
    const json = await callCreateEvent('user-parent', { school_slug: 'school-b' });
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(toolErrorOf(json).message).toBe('You do not have permission to use this tool.');
    expect(backendRequests.some((r) => r.path === '/api/events')).toBe(false);
  });

  it('no active school and no school_slug: refused with a message that names the parameter', async () => {
    const json = await callCreateEvent('user-coord-null', {});
    expect(toolErrorOf(json).code).toBe('VALIDATION_ERROR');
    expect(toolErrorOf(json).message).toContain('school_slug');
    expect(backendRequests.some((r) => r.path === '/api/events')).toBe(false);
  });

  it('no active school but school_slug given: the coordinator is allowed at that school', async () => {
    const json = await callCreateEvent('user-coord-null', { school_slug: 'school-b' });
    expect(json.error).toBeUndefined();
    expect(backendRequests.find((r) => r.path === '/api/events')?.schoolSlug).toBe('school-b');
  });
});

describe('role-gated tools refuse a school the caller does not belong to (#4128)', () => {
  it.each([
    ['list_school_restaurants', { school_slug: 'school-c' }],
    ['get_reconciliation_summary', { school_slug: 'school-c' }],
    ['get_sales_stats', { school_slug: 'school-c' }],
    ['get_meal_counts', { school_slug: 'school-c', date: '2026-12-10' }],
    [
      'schedule_lunch_menu_item',
      { school_slug: 'school-c', restaurant_id: 'r1', menu_item_id: 'm1', menu_date: '2026-12-10' },
    ],
    ['copy_menu_month', { school_slug: 'school-c', source_month: '2026-11', target_month: '2026-12' }],
    [
      'schedule_menu_pattern',
      {
        school_slug: 'school-c',
        window: 'weekly',
        end_date: '2026-12-31',
        anchors: [{ date: '2026-12-07', items: [{ restaurant_id: 'r1', menu_item_id: 'm1' }] }],
      },
    ],
  ])('%s with school_slug %j is refused before any backend call', async (name, args) => {
    backendRequests.length = 0;
    const token = await makeToken('user-coord');
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      },
      ENV,
    );
    const json = (await res.json()) as { error?: { code: number; message: string } };
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(backendRequests).toEqual([]);
  });
});

// PAC tools every pac_cordinator sees when the union of approved roles
// covers them (#5730).
const PAC_TOOLS = ['create_school_event', 'list_school_restaurants', 'get_sales_stats'];

async function mcpMethod(sub: string, method: string) {
  const token = await makeToken(sub);
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
    },
    ENV,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    result?: { tools?: { name: string }[]; instructions?: string };
  };
}

async function listedToolNames(sub: string): Promise<string[]> {
  const json = await mcpMethod(sub, 'tools/list');
  return (json.result?.tools ?? []).map((t) => t.name);
}

describe('tools/list shows role-gated tools at any approved school (#5730)', () => {
  it('a coordinator whose active school has no role sees the PAC tools', async () => {
    const names = await listedToolNames('user-coord');
    for (const tool of PAC_TOOLS) expect(names).toContain(tool);
    expect(names).toContain('get_my_context');
  });

  it('the initialize instructions name the same tools', async () => {
    const json = await mcpMethod('user-coord', 'initialize');
    for (const tool of PAC_TOOLS) expect(json.result?.instructions).toContain(tool);
  });

  it('a coordinator whose active school is the PAC school sees them too', async () => {
    const names = await listedToolNames('user-coord-own');
    for (const tool of PAC_TOOLS) expect(names).toContain(tool);
  });

  it('a coordinator with no active school sees them', async () => {
    const names = await listedToolNames('user-coord-null');
    for (const tool of PAC_TOOLS) expect(names).toContain(tool);
  });

  it('a plain parent sees no PAC tools', async () => {
    const names = await listedToolNames('user-parent');
    expect(names).toContain('get_my_context');
    for (const tool of PAC_TOOLS) expect(names).not.toContain(tool);
  });

  it('a person with only a pending role sees no PAC tools', async () => {
    const names = await listedToolNames('user-pending');
    for (const tool of PAC_TOOLS) expect(names).not.toContain(tool);
  });

  it('a backend without schoolPermissions falls back to the active school', async () => {
    const names = await listedToolNames('user-coord-legacy');
    for (const tool of PAC_TOOLS) expect(names).not.toContain(tool);
  });
});

describe('the FORBIDDEN refusal names school_slug when the role exists elsewhere (#5730)', () => {
  it('a coordinator refused at the active school is told to pass school_slug', async () => {
    const json = await callCreateEvent('user-coord', {});
    const error = toolErrorOf(json);
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(
      'You hold that role at another school. Pass school_slug naming it (org_slug for club tools).',
    );
  });

  it('a coordinator refused at a school she does not belong to gets the same pointer', async () => {
    const json = await callCreateEvent('user-coord', { school_slug: 'school-c' });
    expect(toolErrorOf(json).message).toContain('school_slug');
  });

  it('a backend without schoolPermissions keeps the generic refusal', async () => {
    const json = await callCreateEvent('user-coord-legacy', {});
    expect(toolErrorOf(json).code).toBe('FORBIDDEN');
    expect(toolErrorOf(json).message).toBe('You do not have permission to use this tool.');
  });

  it('a parent with no role anywhere keeps the generic refusal', async () => {
    const json = await callCreateEvent('user-parent', { school_slug: 'school-b' });
    expect(toolErrorOf(json).message).toBe('You do not have permission to use this tool.');
  });
});
