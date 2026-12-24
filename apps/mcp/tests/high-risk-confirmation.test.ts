/**
 * Issue #5877: the backend parks every high-risk admin write with a 202
 * confirmation_required, and this server relays the user's answer. The
 * backend binds the parked row to the school the request named, and it
 * consumes the row before it compares the school. So confirm, cancel and the
 * status read must name the same school, or they fail as not found.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, makeToken, mockBackend } from './jwt-auth.js';
import { toolErrorOf } from './tool-result.js';

const ACTIVE_SCHOOL = 'test-school';
const ELICIT_META = {
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

const PARKED_ROUTES: [string, RegExp][] = [
  ['POST', /^\/api\/events\/[^/]+\/cancel$/],
  ['POST', /^\/api\/programs\/registrations\/[^/]+\/admit$/],
  ['POST', /^\/api\/schools\/[^/]+\/publish$/],
  ['POST', /^\/api\/schools\/[^/]+\/menu\/daily$/],
  ['DELETE', /^\/api\/restaurants\/[^/]+\/items\/[^/]+$/],
  ['DELETE', /^\/api\/orgs\/[^/]+\/teams\/[^/]+$/],
  ['POST', /^\/api\/programs\/registrations$/],
];

// Pending id -> the school its row is bound to.
const rows = new Map<string, string>();
const outcomes: string[] = [];
let minted = 0;

const notFound = () =>
  Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Confirmation not found' } }, { status: 404 });

const parkingBackend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    const { pathname, searchParams } = new URL(req.url);
    // The backend's order: school in the path, then the query, then the active school.
    const school = /\/schools\/([^/]+)/.exec(pathname)?.[1] ?? (searchParams.get('schoolSlug') || ACTIVE_SCHOOL);

    if (pathname === '/api/users/me/context') {
      const res = await mockBackend.fetch(req);
      const body = (await res.json()) as { data: Record<string, unknown> };
      return Response.json({ data: { ...body.data, schoolSlugs: [ACTIVE_SCHOOL, 'other-school', 'club-one'] } });
    }
    if (PARKED_ROUTES.some(([method, path]) => req.method === method && path.test(pathname))) {
      const confirmationId = `pend-${++minted}`;
      rows.set(confirmationId, school);
      return Response.json(
        {
          success: true,
          data: {
            status: 'confirmation_required',
            operation: 'fixture',
            confirmationId,
            expiresAt: '2026-12-24T12:05:00Z',
            summary: 'Fixture summary',
          },
        },
        { status: 202 },
      );
    }
    const match = /^\/api\/confirmations\/([^/]+)(?:\/(confirm|cancel))?$/.exec(pathname);
    if (match) {
      const [, id = '', action] = match;
      const bound = rows.get(id);
      if (action) rows.delete(id);
      if (bound !== school) return notFound();
      if (!action) return Response.json({ data: { status: 'pending', expiresAt: '2026-12-24T12:05:00Z' } });
      outcomes.push(action);
      return Response.json({ data: { id: 'x', deleted: true } });
    }
    return mockBackend.fetch(req);
  },
};

const ENV = {
  ...TEST_ENV,
  INTERNAL_SERVICE_SECRET: 'test-internal-secret',
  PAXAVER_API_CA: parkingBackend,
  PAXAVER_API_US: parkingBackend,
};

interface CallResult {
  result?: { resultType?: string; requestState?: string; structuredContent?: Record<string, unknown> };
  error?: { code: number; message: string };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  token = FULL_TOKEN,
): Promise<CallResult> {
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
        params: { name, arguments: args, ...extra },
      }),
    },
    ENV,
  );
  return (await res.json()) as CallResult;
}

const MENU_ARGS = { restaurant_id: 'r-1', menu_item_id: 'i-1', menu_date: '2026-12-28' };

// [tool, arguments, school the backend binds the parked row to]
const CASES: [string, Record<string, unknown>, string][] = [
  ['cancel_school_event', { event_id: 'e-1' }, ACTIVE_SCHOOL],
  ['archive_restaurant_menu_item', { restaurant_id: 'r-1', menu_item_id: 'i-1' }, ACTIVE_SCHOOL],
  ['admit_program_registration', { registration_id: 'reg-1' }, ACTIVE_SCHOOL],
  ['admit_program_registration', { registration_id: 'reg-1', school_slug: 'other-school' }, 'other-school'],
  ['publish_school_menu', { school_slug: 'other-school' }, 'other-school'],
  ['schedule_lunch_menu_item', { ...MENU_ARGS, school_slug: 'other-school' }, 'other-school'],
  ['delete_club_team', { org_slug: 'club-one', team_id: 't-1' }, 'club-one'],
  // Not an admin write, but its request names a school too.
  ['register_for_program', { program_id: 'p-1', student_id: 'student-1', school_slug: 'other-school' }, 'other-school'],
];

beforeEach(() => {
  rows.clear();
  outcomes.length = 0;
});

describe('high-risk admin writes parked by the backend (#5877)', () => {
  it.each(CASES)('%s %j: accept confirms and decline cancels the parked row', async (tool, args, school) => {
    for (const [answer, outcome] of [
      [{ action: 'accept', content: { confirm: true } }, 'confirm'],
      [{ action: 'decline' }, 'cancel'],
    ] as const) {
      const parked = await callTool(tool, args, { _meta: ELICIT_META });
      expect(parked.result?.resultType).toBe('input_required');
      expect([...rows.values()]).toEqual([school]);
      await callTool(tool, args, {
        _meta: ELICIT_META,
        requestState: parked.result?.requestState,
        inputResponses: { confirm_pending: answer },
      });
      expect(outcomes.at(-1)).toBe(outcome);
    }
    expect(outcomes).toEqual(['confirm', 'cancel']);
  });

  it.each(CASES)('%s %j: a client without forms can poll the parked row', async (tool, args, school) => {
    const { result } = await callTool(tool, args);
    const parked = result?.structuredContent ?? {};
    expect(parked).toMatchObject({ status: 'confirmation_required', schoolSlug: school });
    expect(outcomes).toEqual([]);

    const status = await callTool('get_confirmation_status', {
      confirmation_id: parked.pendingId,
      school_slug: parked.schoolSlug,
    });
    expect(status.result?.structuredContent).toMatchObject({ status: 'pending' });
  });

  it('a token with only the write scope can poll the row it parked', async () => {
    const token = await makeToken('user-full', undefined, { scope: 'openid tools clubs:write' });
    const args = { org_slug: 'club-one', team_id: 't-1' };
    const pendingId = (await callTool('delete_club_team', args, {}, token)).result?.structuredContent?.pendingId;
    const status = await callTool(
      'get_confirmation_status',
      { confirmation_id: pendingId, school_slug: 'club-one' },
      {},
      token,
    );
    expect(status.result?.structuredContent).toMatchObject({ status: 'pending' });
  });

  it('the status read refuses a school the caller does not belong to', async () => {
    const status = await callTool('get_confirmation_status', {
      confirmation_id: 'pend-x',
      school_slug: 'stranger-school',
    });
    expect(toolErrorOf(status).code).toBe('FORBIDDEN');
  });
});
