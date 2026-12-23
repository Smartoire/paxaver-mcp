/**
 * Tool → backend contract tests: asserts the exact path AND the
 * JSON body/query keys each tool sends to the Paxaver backend. The
 * backend mounts menu/daily and restaurant-item routes under /api —
 * not /api/lunch — and its validators take camelCase fields; passing
 * snake_case args through verbatim 400s or silently drops fields.
 */

import { describe, it, expect, vi } from 'vitest';
import Ajv from 'ajv';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, EVENT_COORDINATOR_TOKEN, CHILD_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';
import { ALL_TOOLS } from '../src/schemas.js';
import { toolErrorOf } from './tool-result.js';
import { getToolPolicy } from '../src/lib/policies.js';
import { IDEMPOTENCY_BUCKET_MS, makeIdempotencyKey } from '../src/tools/dispatch.js';

interface BackendCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  idempotencyKey: string | null;
}

const calls: BackendCall[] = [];
const recordingBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    let body: BackendCall['body'];
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      body = undefined;
    }
    calls.push({
      method: req.method,
      path: url.pathname,
      query: url.searchParams,
      body,
      idempotencyKey: req.headers.get('Idempotency-Key'),
    });
    // A free event: register_for_event reads the price before it registers
    // (#3805), and a free event needs no charge confirmation.
    if (req.method === 'GET' && /^\/api\/events\/[^/]+\/detail$/.test(url.pathname)) {
      return Response.json({ data: { id: 'e1', name: 'Free event', ticketPriceCents: 0 } });
    }
    // register_for_program reads the fee from the program list before it
    // registers (#4634); p1 is free, so no charge confirmation is needed.
    if (req.method === 'GET' && url.pathname === '/api/programs') {
      return Response.json({ data: [{ id: 'p1', name: 'Free program', priceCents: 0 }] });
    }
    return mockBackend.fetch(req);
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: recordingBackend, PAXAVER_API_US: recordingBackend };

function contextOverrideBackend(overrides: Record<string, unknown>) {
  return {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const response = await recordingBackend.fetch(req);
      if (new URL(req.url).pathname !== '/api/users/me/context') return response;
      const payload = (await response.json()) as { data: Record<string, unknown> };
      return Response.json({ ...payload, data: { ...payload.data, ...overrides } });
    },
  };
}

// The whole GET /api/users/me/context response for a parent whose active school
// is test-school, key for key as the backend route builds it. The backend does
// not send schoolSlugs and studentSchools yet (#5868): a test of the two fields
// adds them with `schoolLists`.
function parentContextBackend(studentIds: string[], schoolLists: Record<string, unknown> = {}) {
  return {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const response = await recordingBackend.fetch(req);
      if (new URL(req.url).pathname !== '/api/users/me/context') return response;
      return Response.json({
        success: true,
        data: {
          userId: 'user-full',
          email: 'test@paxaver.dev',
          schoolSlug: 'test-school',
          permissions: [],
          schoolPermissions: {},
          isPlatformAdmin: false,
          studentIds,
          childStudentId: null,
          country: 'ca',
          subscription: {
            status: 'active',
            toolLevel: 'full',
            expiry: '2099-07-31T00:00:00Z',
            isTrial: false,
            trial: null,
            source: 'paid',
          },
          ...schoolLists,
        },
      });
    },
  };
}

async function postTool(
  name: string,
  args: Record<string, unknown>,
  env = ENV,
  { id = 1, sessionId = '', token = FULL_TOKEN, extra = {} } = {},
) {
  calls.length = 0;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args, ...extra },
      }),
    },
    env,
  );
  expect(res.status).toBe(200);
  return res;
}

/** A failed tool call is a tool result with isError (#5073), not a protocol error. */
function toolFailure(json: unknown): { code: string; message: string; retryable: boolean } {
  const result = (
    json as {
      result?: {
        isError?: boolean;
        structuredContent?: { error?: { code: string; message: string; retryable: boolean } };
      };
    }
  ).result;
  expect(result?.isError).toBe(true);
  return result?.structuredContent?.error ?? { code: '', message: '', retryable: false };
}

async function callTool(name: string, args: Record<string, unknown>, options = {}, env = ENV) {
  await postTool(name, args, env, options);
  return calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
}

// Property map of a tool's input schema, for schema assertions.
function schemaProps(schema: unknown): Record<string, Record<string, unknown>> {
  return (schema as { properties: Record<string, Record<string, unknown>> }).properties;
}

const draftItem = { menu_item_id: 'item-1', menu_item_name: 'Pizza', price_cents: 550, quantity: 2 };
// The backend prices draft items from the menu — a client-sent
// price_cents must never be forwarded.
const draftItemCamel = { menuItemId: 'item-1', menuItemName: 'Pizza', quantity: 2 };

describe('tool → backend contract', () => {
  it('caps register_for_event quantity at 20 in its input schema', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'register_for_event');
    expect(tool?.inputSchema.properties.quantity).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 20,
    });
  });

  it('advertises an optional request_id on every mutating tool that takes input, and on no other', () => {
    for (const tool of ALL_TOOLS) {
      const mutatesInput = getToolPolicy(tool.name)?.mutates === true && tool.name !== 'sign_out';
      expect(tool.inputSchema.properties.request_id !== undefined, tool.name).toBe(mutatesInput);
      if (mutatesInput) {
        expect(tool.inputSchema.properties.request_id, tool.name).toMatchObject({
          type: 'string',
          minLength: 1,
          maxLength: 128,
        });
        expect(tool.inputSchema.required ?? [], tool.name).not.toContain('request_id');
      }
    }
  });

  it('applies one annotation rule across all advertised tools', () => {
    const destructiveWrites = new Set([
      'sign_out',
      'update_lunch_order_draft',
      'discard_lunch_order_draft',
      'cancel_my_lunch_order',
      'cancel_school_event',
      'register_for_event',
      'donate_to_campaign',
      'cancel_my_event_registration',
      'cancel_my_volunteer_signup',
      'cancel_my_contribution',
      'register_for_program',
      'cancel_program_registration',
      'pay_lunch_order_draft',
      'change_lunch_order',
      'archive_restaurant_menu_item',
      'delete_club_team',
      'set_club_team_staff',
      'set_club_team_roster',
      'publish_school_menu',
    ]);

    const toolNames = new Set(ALL_TOOLS.map((tool) => tool.name));
    expect([...destructiveWrites].filter((name) => !toolNames.has(name))).toEqual([]);

    for (const tool of ALL_TOOLS) {
      const annotations = tool.annotations ?? {};
      expect(typeof annotations.readOnlyHint, `${tool.name} readOnlyHint`).toBe('boolean');
      // The three anonymous directory tools (#5450) read the open public
      // school directory; every other tool stays closed-world.
      expect(annotations.openWorldHint, `${tool.name} openWorldHint`).toBe(
        ['find_school', 'school_profile', 'public_school_events'].includes(tool.name),
      );
      if (annotations.readOnlyHint) {
        expect(annotations.destructiveHint, `${tool.name} destructiveHint`).toBe(false);
        expect(annotations.idempotentHint, `${tool.name} idempotentHint`).toBe(true);
      } else {
        expect(annotations.destructiveHint, `${tool.name} destructiveHint`).toBe(destructiveWrites.has(tool.name));
      }
    }
  });

  it('pins idempotentHint for every advertised tool', () => {
    const expected: Record<string, boolean | undefined> = {
      get_my_context: true,
      sign_out: true,
      get_my_wallet_balance: true,
      list_my_wallet_transactions: true,
      list_pending_approvals: true,
      get_confirmation_status: true,
      list_my_lunch_orders: true,
      get_quick_picks: true,
      get_lunch_menu: true,
      create_lunch_order_draft: false,
      pay_lunch_order_draft: false,
      change_lunch_order: true,
      update_lunch_order_draft: true,
      discard_lunch_order_draft: true,
      cancel_my_lunch_order: false,
      list_school_events: true,
      get_school_event: true,
      list_event_attendees: true,
      create_school_event: false,
      update_school_event: true,
      cancel_school_event: false,
      check_in_event_ticket: false,
      register_for_event: false,
      get_my_calendar: true,
      list_my_notifications: true,
      list_my_event_registrations: true,
      cancel_my_event_registration: false,
      list_my_volunteer_signups: true,
      cancel_my_volunteer_signup: true,
      sign_up_for_volunteer_shift: false,
      create_volunteer_shift: false,
      list_shift_signups: true,
      check_in_volunteer: false,
      list_volunteer_requests: true,
      decide_volunteer_request: false,
      list_event_contributions: true,
      list_event_contribution_roster: true,
      pledge_event_contribution: false,
      cancel_my_contribution: false,
      create_event_contribution_item: false,
      update_event_contribution_item: true,
      create_event_contribution_booth: false,
      update_event_contribution_booth: true,
      list_sports_meets: true,
      get_sports_results: true,
      list_school_programs: true,
      register_for_program: false,
      list_program_registrations: true,
      cancel_program_registration: false,
      admit_program_registration: false,
      list_fundraising_campaigns: true,
      get_reconciliation_summary: true,
      get_sales_stats: true,
      get_meal_counts: true,
      donate_to_campaign: false,
      create_campaign: false,
      update_campaign: true,
      list_school_restaurants: true,
      create_school_restaurant: false,
      draft_announcement: false,
      get_operation_status: true,
      publish_school_menu: false,
      get_publish_status: true,
      list_restaurant_menu_items: true,
      create_restaurant_menu_item: false,
      update_restaurant_menu_item: true,
      archive_restaurant_menu_item: true,
      schedule_lunch_menu_item: false,
      copy_menu_month: true,
      schedule_menu_pattern: true,
      list_family_benefits_info: true,
      get_family_benefit_info: true,
      find_school: true,
      school_profile: true,
      public_school_events: true,
      school_food_programs: true,
      how_to_join: true,
      // Clubs (#5538).
      list_my_club_memberships: true,
      list_club_seasons: true,
      list_club_season_registrations: true,
      list_club_teams: true,
      get_club_team: true,
      list_club_fixtures: true,
      get_club_fixture: true,
      list_club_races: true,
      get_club_race: true,
      list_club_race_entries: true,
      get_club_race_results: true,
      list_club_members: true,
      // Club writes (#5538).
      create_club_season: false,
      update_club_season: true,
      create_club_team: false,
      update_club_team: true,
      delete_club_team: false,
      set_club_team_staff: true,
      set_club_team_roster: true,
      create_club_fixture: false,
      update_club_fixture: true,
      rsvp_club_fixture: true,
    };
    expect(Object.fromEntries(ALL_TOOLS.map((tool) => [tool.name, tool.annotations?.idempotentHint]))).toEqual(
      expected,
    );
  });

  it.each([
    ['student_id is not permitted for this user', 'list_school_restaurants', { student_id: 'other-student' }, ENV],
    [
      'school_slug does not match the user school',
      'get_school_event',
      { event_id: 'e1', school_slug: 'other-school' },
      ENV,
    ],
    [
      'school_slug does not match the user school',
      'list_school_programs',
      { school_slug: '' },
      {
        ...TEST_ENV,
        PAXAVER_API_CA: contextOverrideBackend({ schoolSlug: '', schoolSlugs: ['test-school'] }),
        PAXAVER_API_US: contextOverrideBackend({ schoolSlug: '', schoolSlugs: ['test-school'] }),
      },
    ],
  ])(
    'ownership rejection %s returns invalid params without calling the tool endpoint',
    async (message, name, args, env) => {
      const res = await postTool(name, args, env);
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json)).toEqual({ code: 'FORBIDDEN', message: message, retryable: false });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    },
  );
  it('get_lunch_menu hits /api/schools/:slug/menu/daily', async () => {
    const c = await callTool('get_lunch_menu', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/menu/daily');
  });

  it('get_lunch_menu month queries route to the calendar endpoint', async () => {
    const c = await callTool('get_lunch_menu', { month: '2026-10' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/menu/daily/calendar');
    expect(c?.query.get('year')).toBe('2026');
    expect(c?.query.get('month')).toBe('10');
  });

  it('get_reconciliation_summary hits /api/schools/:slug/reconciliation with month', async () => {
    const c = await callTool('get_reconciliation_summary', { school_slug: 'test-school', month: '2026-11' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/reconciliation');
    expect(c?.query.get('month')).toBe('2026-11');
  });

  it('get_sales_stats hits /api/schools/:slug/sales-stats with date', async () => {
    const c = await callTool('get_sales_stats', { date: '2026-11-02' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/sales-stats');
    expect(c?.query.get('date')).toBe('2026-11-02');
  });

  it('get_meal_counts hits /api/exports/meal-counts with date and schoolSlug', async () => {
    const c = await callTool('get_meal_counts', { date: '2026-11-02' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/exports/meal-counts');
    expect(c?.query.get('date')).toBe('2026-11-02');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
  });

  it('get_meal_counts requires date', async () => {
    const res = await postTool('get_meal_counts', {});
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(json.error.code).toBe(-32602);
    expect(json.error.message).toContain('date');
    expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
  });

  it('get_meal_counts wraps the backend bare array into the declared { date, items } object', async () => {
    // The export route answers a bare JSON array of rows (csv.ts
    // mealCountRows); structuredContent must still be the declared object.
    const mealCountsBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/exports/meal-counts') {
          return Response.json([
            { restaurantName: 'Fixture kitchen', menuItemName: 'Fixture pizza', totalQuantity: 3 },
          ]);
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...ENV, PAXAVER_API_CA: mealCountsBackend, PAXAVER_API_US: mealCountsBackend };
    const res = await postTool('get_meal_counts', { date: '2026-11-02' }, env);
    const json = (await res.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    expect(json.result.structuredContent).toEqual({
      date: '2026-11-02',
      items: [{ restaurantName: 'Fixture kitchen', menuItemName: 'Fixture pizza', totalQuantity: 3 }],
    });
  });

  it('report tools pass the payload through and label it with the user region currency', async () => {
    const reportBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const path = new URL(req.url).pathname;
        if (path.endsWith('/reconciliation')) {
          return Response.json({
            data: {
              month: '2026-11',
              daily: [{ date: '2026-11-02', revenueCents: 1250, netProfitCents: 900 }],
              totals: { revenueCents: 1250, netProfitCents: 900 },
            },
          });
        }
        if (path.endsWith('/sales-stats')) {
          return Response.json({ data: { date: '2026-11-02', totalOrders: 2, totalRevenueCents: 1100 } });
        }
        return mockBackend.fetch(req);
      },
    };
    // The user's country comes from /me/context, so the context served for
    // a token of any region reports the given country.
    const withCountry = (country: string) => ({
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname !== '/api/users/me/context') return reportBackend.fetch(req);
        const payload = (await (await mockBackend.fetch(req)).json()) as { data: Record<string, unknown> };
        return Response.json({ ...payload, data: { ...payload.data, country } });
      },
    });
    // The tool's backend is the user's region binding; the context binding
    // reports that region.
    const REGION_BINDING = { ca: 'PAXAVER_API_CA', us: 'PAXAVER_API_US', mx: 'PAXAVER_API_MX' } as const;
    for (const [country, currency] of [
      ['ca', 'CAD'],
      ['us', 'USD'],
      ['mx', 'MXN'],
    ] as const) {
      const env = { ...ENV, PAXAVER_API_CA: withCountry(country), [REGION_BINDING[country]]: reportBackend };
      const rec = await postTool('get_reconciliation_summary', { month: '2026-11' }, env);
      const recBody = (await rec.json()) as { result: { structuredContent: Record<string, unknown> } };
      expect(recBody.result.structuredContent).toMatchObject({
        month: '2026-11',
        currency,
        totals: { revenueCents: 1250, netProfitCents: 900 },
      });
      const sales = await postTool('get_sales_stats', {}, env);
      const salesBody = (await sales.json()) as { result: { structuredContent: Record<string, unknown> } };
      expect(salesBody.result.structuredContent).toMatchObject({ totalRevenueCents: 1100, currency });
    }
  });

  describe('multi-school parent', () => {
    const schoolLists = {
      schoolSlugs: ['test-school', 'other-school'],
      studentSchools: { 'student-1': 'test-school', 'student-2': 'other-school' },
    };
    const multiSchool = parentContextBackend(['student-1', 'student-2'], schoolLists);
    const MULTI_ENV = { ...ENV, PAXAVER_API_CA: multiSchool, PAXAVER_API_US: multiSchool };
    // The caller's only student attends the second school.
    const secondSchoolStudent = parentContextBackend(['student-1'], {
      schoolSlugs: ['test-school', 'other-school'],
      studentSchools: { 'student-1': 'other-school' },
    });
    const SECOND_ENV = { ...ENV, PAXAVER_API_CA: secondSchoolStudent, PAXAVER_API_US: secondSchoolStudent };
    // The response the backend sends today: neither school list.
    const noLists = parentContextBackend(['student-1', 'student-2']);
    const NO_LISTS_ENV = { ...ENV, PAXAVER_API_CA: noLists, PAXAVER_API_US: noLists };

    it('get_lunch_menu reads a second school the user belongs to', async () => {
      const c = await callTool('get_lunch_menu', { school_slug: 'other-school' }, {}, MULTI_ENV);
      expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/other-school/menu/daily');
    });

    it('get_lunch_menu rejects a school the user does not belong to', async () => {
      const res = await postTool('get_lunch_menu', { school_slug: 'third-school' }, MULTI_ENV);
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json)).toEqual({
        code: 'FORBIDDEN',
        message: 'school_slug does not match the user school',
        retryable: false,
      });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    });

    it('list_my_wallet_transactions scopes to a second school the user belongs to', async () => {
      const c = await callTool('list_my_wallet_transactions', { school_slug: 'other-school' }, {}, MULTI_ENV);
      expect(c?.query.get('schoolSlug')).toBe('other-school');
    });

    it('rejects a student_id paired with a school that is not the student school', async () => {
      const res = await postTool(
        'create_lunch_order_draft',
        { student_id: 'student-1', school_slug: 'other-school', menu_date: '2026-11-23', items: [draftItem] },
        MULTI_ENV,
      );
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json)).toEqual({
        code: 'FORBIDDEN',
        message: 'student does not belong to school_slug',
        retryable: false,
      });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    });

    it('create_lunch_order_draft defaults the school to the student school', async () => {
      const c = await callTool(
        'create_lunch_order_draft',
        { menu_date: '2026-11-23', items: [draftItem] },
        {},
        SECOND_ENV,
      );
      expect(c?.body).toMatchObject({ studentId: 'student-1', schoolSlug: 'other-school' });
    });

    it('create_lunch_order_draft accepts the second school for the defaulted student', async () => {
      const c = await callTool(
        'create_lunch_order_draft',
        { school_slug: 'other-school', menu_date: '2026-11-23', items: [draftItem] },
        {},
        SECOND_ENV,
      );
      expect(c?.body).toMatchObject({ studentId: 'student-1', schoolSlug: 'other-school' });
    });

    it('create_lunch_order_draft rejects a defaulted student paired with another school', async () => {
      const res = await postTool(
        'create_lunch_order_draft',
        { school_slug: 'test-school', menu_date: '2026-11-23', items: [draftItem] },
        SECOND_ENV,
      );
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json)).toEqual({
        code: 'FORBIDDEN',
        message: 'student does not belong to school_slug',
        retryable: false,
      });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    });

    it('get_quick_picks defaults the school to the chosen student school', async () => {
      const c = await callTool('get_quick_picks', { student_id: 'student-2' }, {}, MULTI_ENV);
      expect(c?.query.get('studentId')).toBe('student-2');
      expect(c?.query.get('schoolSlug')).toBe('other-school');
    });

    it('without the school lists, the active school still works', async () => {
      const c = await callTool('get_lunch_menu', { school_slug: 'test-school' }, {}, NO_LISTS_ENV);
      expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/menu/daily');
    });

    it.each([
      ['get_lunch_menu', { school_slug: 'other-school' }],
      [
        'create_lunch_order_draft',
        { student_id: 'student-2', school_slug: 'other-school', menu_date: '2026-11-23', items: [draftItem] },
      ],
    ])('without the school lists, %s rejects a second school', async (name, args) => {
      const res = await postTool(name, args, NO_LISTS_ENV);
      expect(toolErrorOf(await res.json())).toEqual({
        code: 'FORBIDDEN',
        message: 'school_slug does not match the user school',
        retryable: false,
      });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    });

    it('child credential cannot read a second school', async () => {
      // The lists are added to the child's own narrowed context.
      const childBackend = contextOverrideBackend(schoolLists);
      const CHILD_ENV = { ...ENV, PAXAVER_API_CA: childBackend, PAXAVER_API_US: childBackend };
      const res = await postTool('get_lunch_menu', { school_slug: 'other-school' }, CHILD_ENV, {
        token: CHILD_TOKEN,
      });
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json)).toEqual({
        code: 'FORBIDDEN',
        message: 'school_slug does not match the user school',
        retryable: false,
      });
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    });
  });

  it('schedule_lunch_menu_item posts camelCase to the active school by default', async () => {
    const c = await callTool('schedule_lunch_menu_item', {
      restaurant_id: 'r1',
      menu_item_id: 'm1',
      menu_date: '2026-10-01',
      available_qty: 20,
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/schools/test-school/menu/daily');
    expect(c?.body).toEqual({ restaurantId: 'r1', menuItemId: 'm1', menuDate: '2026-10-01', availableQty: 20 });
  });

  it('list_restaurant_menu_items hits /api/restaurants/:id/items', async () => {
    const c = await callTool('list_restaurant_menu_items', { restaurant_id: 'r1' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/restaurants/r1/items');
  });

  it('create_restaurant_menu_item posts camelCase with ingredients as an array', async () => {
    const c = await callTool('create_restaurant_menu_item', {
      restaurant_id: 'r1',
      name: 'Pizza',
      price_cents: 550,
      cost_cents: 300,
      ingredients: ['flour', 'cheese'],
      calories: 700,
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/restaurants/r1/items');
    expect(c?.body).toMatchObject({ name: 'Pizza', priceCents: 550, costCents: 300, calories: 700 });
    expect(c?.body?.ingredients).toEqual(['flour', 'cheese']);
  });

  it('update_restaurant_menu_item maps is_active to isActive and drops is_available', async () => {
    const c = await callTool('update_restaurant_menu_item', {
      restaurant_id: 'r1',
      menu_item_id: 'm1',
      price_cents: 600,
      is_active: false,
      is_available: false,
    });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/restaurants/r1/items/m1');
    expect(c?.body).toMatchObject({ priceCents: 600, isActive: false });
    expect(c?.body).not.toHaveProperty('is_available');
    expect(c?.body).not.toHaveProperty('isAvailable');
  });

  it('archive_restaurant_menu_item hits /api/restaurants/:id/items/:item', async () => {
    const c = await callTool('archive_restaurant_menu_item', { restaurant_id: 'r1', menu_item_id: 'm1' });
    expect(`${c?.method} ${c?.path}`).toBe('DELETE /api/restaurants/r1/items/m1');
  });

  it('create_lunch_order_draft posts camelCase body and item fields', async () => {
    const c = await callTool('create_lunch_order_draft', { menu_date: '2026-10-01', items: [draftItem] });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/lunch/orders/draft');
    expect(c?.body).toMatchObject({ studentId: 'student-1', schoolSlug: 'test-school', menuDate: '2026-10-01' });
    expect(c?.body?.items).toEqual([draftItemCamel]);
  });

  it('update_lunch_order_draft maps item fields to camelCase', async () => {
    const c = await callTool('update_lunch_order_draft', { order_id: 'o1', items: [draftItem] });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/lunch/orders/o1');
    expect(c?.body?.items).toEqual([draftItemCamel]);
  });

  it('update_lunch_order_draft is annotated destructive: items are replaced wholesale (#4124)', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'update_lunch_order_draft');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('draft tools never forward a client-supplied price, even a negative one', async () => {
    const c = await callTool('create_lunch_order_draft', {
      menu_date: '2026-10-01',
      items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', price_cents: -5000, quantity: 1 }],
    });
    expect(c?.body?.items).toEqual([{ menuItemId: 'item-1', menuItemName: 'Pizza', quantity: 1 }]);
    expect(JSON.stringify(c?.body)).not.toContain('priceCents');
  });

  it('draft tools declare selected_choices and the menu declares choiceGroups', () => {
    const create = ALL_TOOLS.find((t) => t.name === 'create_lunch_order_draft');
    const update = ALL_TOOLS.find((t) => t.name === 'update_lunch_order_draft');
    const menu = ALL_TOOLS.find((t) => t.name === 'get_lunch_menu');
    expect(JSON.stringify(create?.inputSchema)).toContain('selected_choices');
    expect(JSON.stringify(update?.inputSchema)).toContain('selected_choices');
    expect(JSON.stringify(menu?.outputSchema)).toContain('choiceGroups');
  });

  it("get_lunch_menu passes each item's choice groups through to the result", async () => {
    const menuBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/schools/test-school/menu/daily') {
          return Response.json({
            data: {
              items: [
                {
                  id: 'dm-1',
                  menuItemId: 'item-1',
                  name: 'Pizza',
                  restaurantName: 'Cafe',
                  priceCents: 550,
                  availableQty: 10,
                  dietaryTags: ['vegetarian'],
                  toppings: ['Cheese', { name: 'Bacon', costCents: 150 }],
                  description: null,
                  imageUrl: null,
                  calories: null,
                  sortOrder: 1,
                  dailySortOrder: 1,
                  isItemAvailable: 1,
                  itemType: 'meal',
                  choiceGroups: [
                    {
                      id: 'grp-toppings',
                      name: 'Toppings',
                      required: true,
                      multiple: false,
                      options: [
                        { id: 'opt-cheese', name: 'Extra cheese', priceAdjustmentCents: 75 },
                        { id: 'opt-olives', name: 'Olives', priceAdjustmentCents: 0 },
                      ],
                    },
                  ],
                  notes: null,
                  orderDeadlineUtc: null,
                  isCombo: 0,
                  combo: null,
                },
              ],
              orderingWindow: { minLeadDays: 1, minDate: '2026-10-01', maxDate: null, orderingPaused: false },
            },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: menuBackend, PAXAVER_API_US: menuBackend };
    const res = await postTool('get_lunch_menu', { date: '2026-10-01' }, env);
    const json = (await res.json()) as {
      result: {
        structuredContent: {
          items: Array<{
            choiceGroups: Array<Record<string, unknown>>;
            toppings: unknown[];
          }>;
        };
      };
    };
    const groups = json.result.structuredContent.items[0]?.choiceGroups ?? [];
    expect(groups[0]).toMatchObject({ id: 'grp-toppings', name: 'Toppings', required: true, multiple: false });
    expect(groups[0]?.options).toEqual([
      { id: 'opt-cheese', name: 'Extra cheese', priceAdjustmentCents: 75 },
      { id: 'opt-olives', name: 'Olives', priceAdjustmentCents: 0 },
    ]);
    // The backend stores toppings as plain strings (CSV imports) or
    // {name, costCents} objects (item API); both shapes pass through.
    expect(json.result.structuredContent.items[0]?.toppings).toEqual(['Cheese', { name: 'Bacon', costCents: 150 }]);
  });

  it('get_lunch_menu degrades a non-object combo to null so the result matches its outputSchema (#4573)', async () => {
    const combo = { mainItemId: 'item-main', sideItemIds: ['item-side'], comboPriceCents: 800 };
    const menuBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/schools/test-school/menu/daily') {
          return Response.json({
            data: {
              items: [
                // A real combo passes through; isCombo arrives as the SQLite 0/1.
                {
                  id: 'dm-1',
                  menuItemId: 'item-combo',
                  name: 'Combo meal',
                  restaurantName: 'Cafe',
                  priceCents: 900,
                  availableQty: null,
                  notes: null,
                  orderDeadlineUtc: null,
                  description: null,
                  imageUrl: null,
                  calories: null,
                  sortOrder: 1,
                  dailySortOrder: 1,
                  isItemAvailable: 1,
                  itemType: 'meal',
                  toppings: [],
                  dietaryTags: [],
                  choiceGroups: [],
                  isCombo: 1,
                  combo,
                },
                // Rows created without combo data store '[]' in the backend
                // column; JSON.parse yields an array the schema cannot take.
                {
                  id: 'dm-2',
                  menuItemId: 'item-empty',
                  name: 'Empty combo',
                  restaurantName: 'Cafe',
                  priceCents: 500,
                  availableQty: null,
                  notes: null,
                  orderDeadlineUtc: null,
                  description: null,
                  imageUrl: null,
                  calories: null,
                  sortOrder: 2,
                  dailySortOrder: 2,
                  isItemAvailable: 1,
                  itemType: 'meal',
                  toppings: [],
                  dietaryTags: [],
                  choiceGroups: [],
                  isCombo: 1,
                  combo: [],
                },
                {
                  id: 'dm-3',
                  menuItemId: 'item-none',
                  name: 'No combo',
                  restaurantName: 'Cafe',
                  priceCents: 400,
                  availableQty: null,
                  notes: null,
                  orderDeadlineUtc: null,
                  description: null,
                  imageUrl: null,
                  calories: null,
                  sortOrder: 3,
                  dailySortOrder: 3,
                  isItemAvailable: 1,
                  itemType: 'meal',
                  toppings: [],
                  dietaryTags: [],
                  choiceGroups: [],
                  isCombo: 0,
                  combo: null,
                },
              ],
              orderingWindow: { minLeadDays: 1, minDate: '2026-10-01', maxDate: null, orderingPaused: false },
            },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: menuBackend, PAXAVER_API_US: menuBackend };
    const res = await postTool('get_lunch_menu', { date: '2026-10-01' }, env);
    const json = (await res.json()) as {
      result: { structuredContent: { items: Array<Record<string, unknown>> } };
    };
    const items = json.result.structuredContent.items;
    expect(items[0]?.combo).toEqual(combo);
    expect(items[0]?.isCombo).toBe(true);
    expect(items[1]?.combo).toBeNull();
    expect(items[2]?.combo).toBeNull();

    const outputSchema = ALL_TOOLS.find((t) => t.name === 'get_lunch_menu')?.outputSchema;
    expect(outputSchema).toBeDefined();
    const validate = new Ajv({ allErrors: true }).compile(outputSchema!);
    expect(validate(json.result.structuredContent), JSON.stringify(validate.errors)).toBe(true);
  });

  it('create_lunch_order_draft maps selected_choices to selectedChoices', async () => {
    const c = await callTool('create_lunch_order_draft', {
      menu_date: '2026-10-01',
      items: [
        {
          menu_item_id: 'item-1',
          menu_item_name: 'Pizza',
          quantity: 2,
          selected_choices: [
            { group_id: 'grp-toppings', option_id: 'opt-cheese' },
            { group_id: 'grp-size', option_id: 'opt-large' },
          ],
        },
      ],
    });
    expect(c?.body?.items).toEqual([
      {
        menuItemId: 'item-1',
        menuItemName: 'Pizza',
        quantity: 2,
        selectedChoices: [
          { groupId: 'grp-toppings', optionId: 'opt-cheese' },
          { groupId: 'grp-size', optionId: 'opt-large' },
        ],
      },
    ]);
  });

  it('update_lunch_order_draft maps selected_choices to selectedChoices', async () => {
    const c = await callTool('update_lunch_order_draft', {
      order_id: 'o1',
      items: [
        {
          menu_item_id: 'item-1',
          menu_item_name: 'Pizza',
          quantity: 1,
          selected_choices: [{ group_id: 'grp-toppings', option_id: 'opt-cheese' }],
        },
      ],
    });
    expect(c?.body?.items).toEqual([
      {
        menuItemId: 'item-1',
        menuItemName: 'Pizza',
        quantity: 1,
        selectedChoices: [{ groupId: 'grp-toppings', optionId: 'opt-cheese' }],
      },
    ]);
  });

  it('draft tools map selected_toppings to selectedToppings and forward no price', async () => {
    const toppings = ['Pepperoni', 'Mushrooms'];
    const created = await callTool('create_lunch_order_draft', {
      menu_date: '2026-10-01',
      items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1, selected_toppings: toppings }],
    });
    expect(created?.body?.items).toEqual([
      { menuItemId: 'item-1', menuItemName: 'Pizza', quantity: 1, selectedToppings: toppings },
    ]);
    const updated = await callTool('update_lunch_order_draft', {
      order_id: 'o1',
      items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1, selected_toppings: toppings }],
    });
    expect(updated?.body?.items).toEqual([
      { menuItemId: 'item-1', menuItemName: 'Pizza', quantity: 1, selectedToppings: toppings },
    ]);
    expect(JSON.stringify(updated?.body)).not.toContain('priceCents');
  });

  it('draft items without toppings send no selectedToppings key', async () => {
    const c = await callTool('create_lunch_order_draft', { menu_date: '2026-10-01', items: [draftItem] });
    expect((c?.body as { items: object[] }).items[0]).not.toHaveProperty('selectedToppings');
  });

  it('draft tools declare selected_toppings as an array of topping names', () => {
    const create = ALL_TOOLS.find((t) => t.name === 'create_lunch_order_draft');
    const items = schemaProps(create?.inputSchema).items as { items: { properties: Record<string, unknown> } };
    expect(items.items.properties.selected_toppings).toEqual(
      expect.objectContaining({ type: 'array', items: { type: 'string' } }),
    );
  });

  it('get_my_calendar hits /api/users/me/calendar and passes month through', async () => {
    const c = await callTool('get_my_calendar', { month: '2026-11' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/users/me/calendar');
    expect(c?.query.get('month')).toBe('2026-11');
    expect(c?.body).toBeUndefined();
  });

  it('get_my_calendar without month leaves the backend to pick the current month', async () => {
    const c = await callTool('get_my_calendar', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/users/me/calendar');
    expect(c?.query.get('month')).toBeNull();
  });

  it('get_my_calendar rejects a malformed month before calling the backend', async () => {
    const res = await postTool('get_my_calendar', { month: '2026-13' });
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(json.error).toEqual({ code: -32602, message: 'month must be YYYY-MM' });
    expect(calls.filter((call) => call.path === '/api/users/me/calendar')).toEqual([]);
  });

  it('get_my_calendar rejects a malformed month in its input schema', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'get_my_calendar');
    const pattern = new RegExp(String(schemaProps(tool?.inputSchema)['month']?.pattern));
    expect(pattern.test('2026-11')).toBe(true);
    expect(pattern.test('2026-13')).toBe(false);
    expect(pattern.test('2026-1')).toBe(false);
  });

  it('list_my_notifications hits /api/notifications with limit and bounds it 1-100', async () => {
    const c = await callTool('list_my_notifications', { limit: 5 });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/notifications');
    expect(c?.query.get('limit')).toBe('5');
    const tool = ALL_TOOLS.find((t) => t.name === 'list_my_notifications');
    expect(schemaProps(tool?.inputSchema).limit).toEqual(
      expect.objectContaining({ type: 'integer', minimum: 1, maximum: 100 }),
    );
    const none = await callTool('list_my_notifications', {});
    expect(none?.query.get('limit')).toBeNull();
  });

  it.each([0, -1, 101, 2.5])('list_my_notifications rejects limit %s before calling the backend', async (limit) => {
    const res = await postTool('list_my_notifications', { limit });
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(json.error).toEqual({ code: -32602, message: 'limit must be an integer between 1 and 100' });
    expect(calls.filter((call) => call.path === '/api/notifications')).toEqual([]);
  });

  it.each([
    ['create_lunch_order_draft', { menu_date: '2026-10-01', items: [draftItem] }],
    ['update_lunch_order_draft', { order_id: 'o1', items: [draftItem] }],
  ])('%s surfaces the backend validation message naming the missing choice group', async (name, args) => {
    const rejectBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/lunch/orders/draft' || url.pathname === '/api/lunch/orders/o1') {
          return Response.json(
            {
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Please select: Toppings', details: null },
            },
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: rejectBackend, PAXAVER_API_US: rejectBackend };
    const res = await postTool(name, args, env);
    const json = await res.json();
    expect(toolFailure(json).code).toBe('VALIDATION_ERROR');
    expect(toolFailure(json).message).toContain('Toppings');
    expect(toolFailure(json).message).not.toContain('0X');
  });

  it('pay_lunch_order_draft sends tipCents', async () => {
    const c = await callTool('pay_lunch_order_draft', { order_id: 'o1', tip_cents: 100 });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/lunch/orders/o1/finalize');
    expect(c?.body).toEqual({ tipCents: 100, walletOnly: true });
  });

  it('create_school_event posts camelCase to /api/events', async () => {
    const c = await callTool('create_school_event', {
      name: 'Fun Fair',
      event_date: '2026-10-15',
      ticket_price_cents: 500,
      max_capacity: 100,
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events');
    expect(c?.body).toMatchObject({
      schoolSlug: 'test-school',
      name: 'Fun Fair',
      eventDate: '2026-10-15',
      ticketPriceCents: 500,
      maxCapacity: 100,
    });
  });

  it('update_school_event sends only schema fields, snake_case (backend allowedFields)', async () => {
    const c = await callTool('update_school_event', {
      event_id: 'e1',
      ticket_price_cents: 750,
      status: 'completed',
      school_slug: 'test-school',
      created_by: 'someone-else',
    });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/events/e1');
    expect(c?.body).toEqual({ ticket_price_cents: 750, status: 'completed' });
  });

  it('create_campaign posts camelCase fields (no markup) to /api/fundraising at the active school', async () => {
    const c = await callTool('create_campaign', {
      name: 'Spring Drive',
      description: 'Books',
      goal_cents: 50000,
      start_date: '2026-03-01',
      end_date: '2026-04-30',
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/fundraising');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({
      name: 'Spring Drive',
      description: 'Books',
      goalCents: 50000,
      startDate: '2026-03-01',
      endDate: '2026-04-30',
    });
  });

  it('create_campaign forwards an explicit school_slug as the backend query school', async () => {
    const c = await callTool('create_campaign', { name: 'Drive', school_slug: 'other-school' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/fundraising');
    expect(c?.query.get('schoolSlug')).toBe('other-school');
    expect(c?.body).toMatchObject({ name: 'Drive' });
  });

  it('create_campaign refuses an impossible date before any backend call', async () => {
    const res = await postTool('create_campaign', { name: 'Drive', end_date: '2026-02-30' });
    const json = (await res.json()) as { error?: { code?: number } };
    expect(json.error?.code).toBe(-32602);
    expect(calls.filter((c) => c.path === '/api/fundraising')).toHaveLength(0);
  });

  it('update_campaign sends only the fields the caller set; null clears a field', async () => {
    const c = await callTool('update_campaign', { campaign_id: 'camp-1', goal_cents: null, is_active: false });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/fundraising/camp-1');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({ goalCents: null, isActive: false });
  });

  it('update_campaign forwards an explicit school_slug as the backend query school', async () => {
    const c = await callTool('update_campaign', {
      campaign_id: 'camp-1',
      name: 'Renamed',
      school_slug: 'other-school',
    });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/fundraising/camp-1');
    expect(c?.query.get('schoolSlug')).toBe('other-school');
    expect(c?.body).toEqual({ name: 'Renamed' });
  });

  it('get_school_event hits /api/events/:id/detail with the active school query', async () => {
    const c = await callTool('get_school_event', { event_id: 'e1' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/events/e1/detail');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
  });

  it('get_school_event forwards the selected school for platform admins', async () => {
    const backend = contextOverrideBackend({ isPlatformAdmin: true });
    const env = { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
    const c = await callTool('get_school_event', { event_id: 'e1', school_slug: 'other-school' }, {}, env);
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/events/e1/detail');
    expect(c?.query.get('schoolSlug')).toBe('other-school');
  });

  it('get_school_event declares the shift contract sign_up_for_volunteer_shift consumes', () => {
    const event = ALL_TOOLS.find((t) => t.name === 'get_school_event');
    const props = event?.outputSchema?.properties as Record<
      string,
      { items?: { properties?: Record<string, { type?: unknown }> } }
    >;
    expect(props?.shifts?.items?.properties?.id).toMatchObject({ type: 'string' });
    expect(props?.mySignups?.items?.properties?.signupId).toMatchObject({ type: 'string' });
    const signup = ALL_TOOLS.find((t) => t.name === 'sign_up_for_volunteer_shift');
    expect(signup?.description).toContain('get_school_event');
    expect(JSON.stringify(signup?.inputSchema)).not.toContain('notes');
  });

  it('a shift id returned by get_school_event feeds sign_up_for_volunteer_shift', async () => {
    const detail = {
      id: 'e1',
      schoolSlug: 'test-school',
      name: 'Fun Fair',
      eventDate: '2026-10-15',
      shifts: [
        {
          id: 'shift-7',
          title: 'Setup crew',
          description: null,
          shiftDate: '2026-10-15',
          startTime: '17:00',
          endTime: '19:00',
          slots: 4,
          filled: 1,
          status: 'open',
        },
      ],
      mySignups: [],
    };
    const detailBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/events/e1/detail') {
          return Response.json({ data: detail });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: detailBackend, PAXAVER_API_US: detailBackend };

    const res = await postTool('get_school_event', { event_id: 'e1' }, env);
    const json = (await res.json()) as { result: { structuredContent: { shifts: { id: string }[] } } };
    const shiftId = json.result.structuredContent.shifts[0]?.id;
    expect(shiftId).toBe('shift-7');

    const c = await callTool('sign_up_for_volunteer_shift', { shift_id: shiftId }, {}, env);
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/volunteers/signups');
    expect(c?.body).toEqual({ shiftId: 'shift-7' });
  });

  it('sign_up_for_volunteer_shift sends shiftId', async () => {
    const c = await callTool('sign_up_for_volunteer_shift', { shift_id: 's1', notes: 'not a declared input' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/volunteers/signups');
    expect(c?.body).toEqual({ shiftId: 's1' });
  });

  it('draft_announcement posts the backend draft schema to the school announcements route', async () => {
    // The backend answers the stored announcement row; the adapter maps
    // id → operation_id and adds the approval page URL (#5611).
    const announcementBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const recorded = await recordingBackend.fetch(req);
        const url = new URL(req.url);
        if (req.method === 'POST' && url.pathname === '/api/schools/test-school/announcements') {
          return Response.json({
            data: {
              id: 'ann-1',
              schoolSlug: 'test-school',
              title: 'Bake sale',
              body: 'Bake sale moved to Friday',
              sourceLang: 'en',
              audience: { type: 'event', eventId: 'e1' },
              channels: ['in_app', 'email'],
              status: 'draft',
              scheduledAt: null,
              sentAt: null,
              requiresApproval: true,
              createdBy: 'user-full',
              translations: [{ lang: 'fr', title: 'Vide-grenier', body: 'La vente part vendredi' }],
            },
          });
        }
        return recorded;
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: announcementBackend, PAXAVER_API_US: announcementBackend };

    const res = await postTool(
      'draft_announcement',
      {
        title: 'Bake sale',
        body: 'Bake sale moved to Friday',
        source_lang: 'en',
        audience: 'event_registrants',
        event_id: 'e1',
        channels: ['in_app', 'email'],
        translations: [{ language: 'fr', title: 'Vide-grenier', body: 'La vente part vendredi' }],
      },
      env,
    );
    const sent = calls.filter((c) => c.path !== '/api/users/me/context');
    expect(sent.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/schools/test-school/announcements']);
    expect(sent[0]?.body).toEqual({
      title: 'Bake sale',
      body: 'Bake sale moved to Friday',
      sourceLang: 'en',
      audience: { type: 'event', eventId: 'e1' },
      channels: ['in_app', 'email'],
      translations: [{ lang: 'fr', title: 'Vide-grenier', body: 'La vente part vendredi' }],
    });
    expect(sent[0]?.idempotencyKey).toMatch(/^mcp-draft_announcement-[0-9a-f]{64}$/);

    const json = (await res.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    const out = json.result.structuredContent;
    expect(out.operation_id).toBe('ann-1');
    expect(out.status).toBe('draft');
    expect(out.requires_approval).toBe(true);
    expect(out.approval_url).toContain('/test-school/announcements');
    expect(out.createdBy).toBeUndefined();
    expect(out.created_by).toBeUndefined();
  });

  it('draft_announcement maps the grade_division audience and requires its args', async () => {
    const c = await callTool('draft_announcement', {
      title: 'Picture day',
      body: 'Picture day is Friday',
      audience: 'grade_division',
      grade: '3',
      division: 'A',
    });
    expect(c?.body?.audience).toEqual({ type: 'grade', grade: '3', division: 'A' });

    const missing = await postTool('draft_announcement', {
      title: 'Picture day',
      body: 'Picture day is Friday',
      audience: 'grade_division',
    });
    const json = (await missing.json()) as { error?: { code: number } };
    expect(json.error?.code).toBe(-32602);
  });

  it('get_operation_status reads one announcement by operation_id at the active school', async () => {
    const c = await callTool('get_operation_status', { operation_id: 'draft-42' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/announcements/draft-42');
    expect(c?.idempotencyKey).toBeNull();
  });

  // Publish tools (#5099): the backend answers the literal publish
  // payloads (apps/backend routes/schools/publish.ts).
  const PUBLISH_STEPS = {
    reports: { status: 'ok', result: { generated: 1, errors: [] } },
    labels: { status: 'ok', result: { marked: 0 } },
    cleanup: { status: 'ok', result: { cancelled: 0 } },
    calendar: { status: 'ok', result: { events: 0, menuDays: 0, cdnMonths: 0 } },
    caches: { status: 'ok', result: { userCalendarsInvalidated: 0 } },
  };

  function publishBackend(operationStatus: string) {
    return {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const recorded = await recordingBackend.fetch(req);
        const url = new URL(req.url);
        if (req.method === 'POST' && /^\/api\/schools\/[^/]+\/publish$/.test(url.pathname)) {
          return Response.json({
            data: {
              schoolSlug: 'test-school',
              publishedAt: '2026-12-20T10:00:00Z',
              operationId: 'op-1',
              operationStatus,
              reports: { generated: 1, errors: [] },
              labels: { marked: 0 },
              cleanup: { cancelled: 0 },
              calendar: { events: 0, menuDays: 0, cdnMonths: 0 },
              caches: { userCalendarsInvalidated: 0 },
            },
          });
        }
        if (req.method === 'GET' && /^\/api\/schools\/[^/]+\/publish\/operations\/[^/]+$/.test(url.pathname)) {
          return Response.json({
            data: {
              operationId: 'op-1',
              schoolSlug: 'test-school',
              day: '2026-12-20',
              status: operationStatus,
              attempts: 1,
              steps: PUBLISH_STEPS,
              createdAt: '2026-12-20T10:00:00Z',
              updatedAt: '2026-12-20T10:01:00Z',
            },
          });
        }
        return recorded;
      },
    };
  }

  function publishEnv(operationStatus: string) {
    const backend = publishBackend(operationStatus);
    return { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };
  }

  it('publish_school_menu posts to the school publish route with no body and an idempotency key', async () => {
    const c = await callTool('publish_school_menu', {}, {}, publishEnv('succeeded'));
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/schools/test-school/publish');
    expect(c?.body).toBeUndefined();
    expect(c?.idempotencyKey).toMatch(/^mcp-publish_school_menu-[0-9a-f]{64}$/);
  });

  it('publish_school_menu honors an explicit school_slug', async () => {
    const c = await callTool('publish_school_menu', { school_slug: 'test-school' }, {}, publishEnv('succeeded'));
    expect(c?.path).toBe('/api/schools/test-school/publish');
  });

  it('publish_school_menu keeps every backend field and reports operation pending while running', async () => {
    const res = await postTool('publish_school_menu', {}, publishEnv('running'));
    const json = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
    const out = json.result.structuredContent;
    expect(out.operationId).toBe('op-1');
    expect(out.operationStatus).toBe('running');
    expect(out.reports).toEqual({ generated: 1, errors: [] });
    expect(out.operation).toEqual({ id: 'op-1', status: 'pending', confirmed: false });
  });

  it('publish_school_menu reports operation completed once the run succeeded', async () => {
    const res = await postTool('publish_school_menu', {}, publishEnv('succeeded'));
    const json = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
    expect(json.result.structuredContent.operation).toEqual({ id: 'op-1', status: 'completed', confirmed: true });
  });

  it('publish_school_menu fails the call on an unrecognized operationStatus', async () => {
    const res = await postTool('publish_school_menu', {}, publishEnv('exploded'));
    const json = (await res.json()) as { result?: { isError?: boolean } };
    expect(json.result?.isError).toBe(true);
  });

  it('get_publish_status reads the operation and maps the backend state to the public shape', async () => {
    const c = await callTool('get_publish_status', { operation_id: 'op-1' }, {}, publishEnv('running'));
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/schools/test-school/publish/operations/op-1');
    expect(c?.idempotencyKey).toBeNull();

    const res = await postTool('get_publish_status', { operation_id: 'op-1' }, publishEnv('running'));
    const json = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
    expect(json.result.structuredContent).toEqual({
      operation_id: 'op-1',
      school_slug: 'test-school',
      kind: 'publish',
      day: '2026-12-20',
      status: 'pending',
      progress: { reports: 'ok', labels: 'ok', cleanup: 'ok', calendar: 'ok', caches: 'ok' },
      attempts: 1,
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:01:00Z',
    });
  });

  it('get_publish_status maps succeeded to completed and failed to failed', async () => {
    for (const [backend, expected] of [
      ['succeeded', 'completed'],
      ['failed', 'failed'],
    ] as const) {
      const res = await postTool('get_publish_status', { operation_id: 'op-1' }, publishEnv(backend));
      const json = (await res.json()) as { result: { structuredContent: { status: string } } };
      expect(json.result.structuredContent.status).toBe(expected);
    }
  });

  it('get_publish_status rejects unsafe ids locally without a backend call', async () => {
    for (const args of [
      { operation_id: 'a/b' },
      { operation_id: '../x' },
      { operation_id: 'op-1', school_slug: 'bad slug!' },
    ]) {
      const res = await postTool('get_publish_status', args, publishEnv('succeeded'));
      const json = (await res.json()) as { error?: { code: number } };
      expect(json.error?.code).toBe(-32602);
    }
    expect(calls.filter((c) => c.path !== '/api/users/me/context')).toEqual([]);
  });

  it('get_publish_status fails the call on an unrecognized backend status', async () => {
    const res = await postTool('get_publish_status', { operation_id: 'op-1' }, publishEnv('melted'));
    const json = (await res.json()) as { result?: { isError?: boolean } };
    expect(json.result?.isError).toBe(true);
  });

  it('an ordinary synchronous write gains operation completed with no fabricated id', async () => {
    const res = await postTool('create_restaurant_menu_item', { restaurant_id: 'r1', name: 'Soup' });
    const json = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
    expect(json.result.structuredContent.operation).toEqual({ status: 'completed', confirmed: true });
  });

  it('a write result emits no output_schema_mismatch for the attached operation field', async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
    try {
      const res = await postTool('create_restaurant_menu_item', { restaurant_id: 'r1', name: 'Soup' });
      expect(res.status).toBe(200);
      const publish = await postTool('publish_school_menu', {}, publishEnv('running'));
      expect(publish.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    const mismatches = logged
      .map((line) => {
        try {
          return JSON.parse(line) as { event?: string; tool?: string; path?: string };
        } catch {
          return null;
        }
      })
      .filter((entry) => entry?.event === 'mcp.output_schema_mismatch');
    // The mock backend answers {ok:true} for the menu-item write, so its
    // own required fields can mismatch — what must never mismatch is the
    // dispatcher-attached `operation` block. publish_school_menu's mock
    // payload is complete, so it must not mismatch at all.
    expect(mismatches.filter((entry) => String(entry?.path).startsWith('operation'))).toEqual([]);
    expect(mismatches.filter((entry) => entry?.tool === 'publish_school_menu')).toEqual([]);
  });

  it('read tools and sign_out carry no operation field', async () => {
    const menu = await postTool('get_lunch_menu', {});
    const menuJson = (await menu.json()) as { result: { structuredContent: Record<string, unknown> } };
    expect(menuJson.result.structuredContent.operation).toBeUndefined();

    const out = await postTool('sign_out', {}, { ...ENV });
    const outJson = (await out.json()) as { result?: { structuredContent?: Record<string, unknown> } };
    expect(outJson.result?.structuredContent?.operation).toBeUndefined();
  });

  it('every mutating tool outputSchema declares the operation field; sign_out is exempt', () => {
    for (const tool of ALL_TOOLS) {
      const mutates = getToolPolicy(tool.name)?.mutates === true && tool.name !== 'sign_out';
      if (!mutates) continue;
      expect(tool.outputSchema?.properties.operation, tool.name).toBeDefined();
      expect(tool.outputSchema?.required, tool.name).toContain('operation');
    }
    expect(ALL_TOOLS.find((t) => t.name === 'sign_out')?.outputSchema?.properties.operation).toBeUndefined();
  });

  it('create_school_restaurant uses the active school in path and body by default', async () => {
    const c = await callTool('create_school_restaurant', { name: 'Cafe', tax_percent: 5 });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/schools/test-school/restaurants');
    expect(c?.body).toMatchObject({ schoolSlug: 'test-school', name: 'Cafe', taxPercent: 5 });
  });

  it('platform admins use the selected school consistently for restaurant creation and menu scheduling', async () => {
    expect(
      ALL_TOOLS.find((tool) => tool.name === 'schedule_lunch_menu_item')?.inputSchema.properties.school_slug,
    ).toEqual({
      type: 'string',
      description: 'School slug (defaults to active school)',
    });
    const backend = contextOverrideBackend({ isPlatformAdmin: true });
    const env = { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };

    const restaurant = await callTool(
      'create_school_restaurant',
      { school_slug: 'other-school', name: 'Cafe' },
      {},
      env,
    );
    expect(restaurant?.path).toBe('/api/schools/other-school/restaurants');
    expect(restaurant?.body?.schoolSlug).toBe('other-school');

    const menu = await callTool(
      'schedule_lunch_menu_item',
      { school_slug: 'other-school', restaurant_id: 'r1', menu_item_id: 'm1', menu_date: '2026-10-01' },
      {},
      env,
    );
    expect(menu?.path).toBe('/api/schools/other-school/menu/daily');
    expect(menu?.body).toEqual({ restaurantId: 'r1', menuItemId: 'm1', menuDate: '2026-10-01' });
  });

  it('list_my_lunch_orders sends studentId and date range', async () => {
    const c = await callTool('list_my_lunch_orders', { student_id: 'student-1', menu_date: '2026-10-01' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/lunch/orders');
    expect(c?.query.get('studentId')).toBe('student-1');
    expect(c?.query.get('start')).toBe('2026-10-01');
    expect(c?.query.get('end')).toBe('2026-10-01');
  });

  it('list_my_lunch_orders month filter sends the real last day of the month', async () => {
    const cases: Array<[string, string]> = [
      ['2026-02', '2026-02-28'],
      ['2028-02', '2028-02-29'],
      ['2026-11', '2026-11-30'],
      ['2026-10', '2026-10-31'],
    ];
    for (const [month, end] of cases) {
      const c = await callTool('list_my_lunch_orders', { month });
      expect(c?.query.get('start')).toBe(`${month}-01`);
      expect(c?.query.get('end')).toBe(end);
    }
  });

  it('order tools stay under /api/lunch/orders', async () => {
    const c = await callTool('list_my_lunch_orders', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/lunch/orders');
  });

  it('list_my_lunch_orders refuses another student for a school admin without linked students', async () => {
    const admin = { permissions: ['lunch_cordinator'], studentIds: [] };
    const env = {
      ...TEST_ENV,
      PAXAVER_API_CA: contextOverrideBackend(admin),
      PAXAVER_API_US: contextOverrideBackend(admin),
    };
    const res = await postTool('list_my_lunch_orders', { student_id: 'other-student' }, env);
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(toolErrorOf(json)).toEqual({
      code: 'FORBIDDEN',
      message: 'student_id is not permitted for this user',
      retryable: false,
    });
    expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
  });

  it('list_my_lunch_orders student_id schema does not promise admin filtering', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'list_my_lunch_orders');
    const description = (tool?.inputSchema.properties.student_id as { description: string }).description;
    expect(description).toBe('Filter to a specific student (must be your own student, from get_my_context)');
  });

  it('pay_lunch_order_draft requests wallet-only finalize and never advertises paymentUrl', async () => {
    const c = await callTool('pay_lunch_order_draft', { order_id: 'o1', tip_cents: 100 });
    expect(c?.body).toEqual({ tipCents: 100, walletOnly: true });

    const { ALL_TOOLS } = await import('../src/schemas.js');
    const tool = ALL_TOOLS.find((t) => t.name === 'pay_lunch_order_draft');
    const props = tool?.outputSchema?.properties as Record<string, unknown>;
    expect(props.orderId).toBeDefined();
    expect(props.paymentUrl).toBeUndefined();
    expect(JSON.stringify(tool)).not.toContain('paymentUrl');
  });

  it('insufficient wallet balance returns top-up guidance, not a payment link', async () => {
    const insufficientBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/lunch/orders/o1/finalize') {
          return new Response(JSON.stringify({ error: '0XEC9798CDD8: Insufficient balance' }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return mockBackend.fetch(req);
      },
    };
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'pay_lunch_order_draft', arguments: { order_id: 'o1' } },
        }),
      },
      { ...TEST_ENV, PAXAVER_API_CA: insufficientBackend, PAXAVER_API_US: insufficientBackend },
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(toolFailure(json).message).toContain('/wallet/top-up');
    expect(toolFailure(json).message).not.toContain('paymentUrl');
  });

  it('a 200 awaiting_payment split response never relays paymentUrl', async () => {
    const splitBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/lunch/orders/o1/finalize') {
          return new Response(
            JSON.stringify({
              data: {
                orderId: 'o1',
                status: 'awaiting_payment',
                itemTotalCents: 1200,
                tipCents: 0,
                paymentUrl: 'https://checkout.stripe.com/c/pay/test-session',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return mockBackend.fetch(req);
      },
    };
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'pay_lunch_order_draft', arguments: { order_id: 'o1' } },
        }),
      },
      { ...TEST_ENV, PAXAVER_API_CA: splitBackend, PAXAVER_API_US: splitBackend },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { error?: { message: string } };
    expect(toolErrorOf(json).message).toContain('/wallet/top-up');
    expect(JSON.stringify(json)).not.toContain('checkout.stripe.com');
  });

  it('change_lunch_order posts the wallet-only change body with camelCase items and toppings', async () => {
    const c = await callTool('change_lunch_order', {
      order_id: 'o1',
      items: [
        {
          menu_item_id: 'item-1',
          menu_item_name: 'Pizza',
          quantity: 2,
          price_cents: 550,
          selected_choices: [{ group_id: 'grp-toppings', option_id: 'opt-cheese' }],
          selected_toppings: ['Bacon'],
        },
      ],
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/lunch/orders/o1/change');
    expect(c?.body).toEqual({
      items: [
        {
          menuItemId: 'item-1',
          menuItemName: 'Pizza',
          quantity: 2,
          selectedChoices: [{ groupId: 'grp-toppings', optionId: 'opt-cheese' }],
          selectedToppings: ['Bacon'],
        },
      ],
      walletOnly: true,
    });
    expect(c?.idempotencyKey).toMatch(/^mcp-change_lunch_order-[0-9a-f]{64}$/);
  });

  it('change_lunch_order never forwards a client-sent price', async () => {
    const c = await callTool('change_lunch_order', {
      order_id: 'o1',
      items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1, price_cents: -5000 }],
    });
    expect(c?.body?.items).toEqual([{ menuItemId: 'item-1', menuItemName: 'Pizza', quantity: 1 }]);
    expect(JSON.stringify(c?.body)).not.toContain('priceCents');
    expect(JSON.stringify(c?.body)).not.toContain('price_cents');
  });

  it('change_lunch_order relays the backend validation message on 422', async () => {
    const rejectBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/lunch/orders/o1/change') {
          return Response.json(
            {
              success: false,
              error: { code: 'VALIDATION_ERROR', message: '0X1A2B3C: Item is not on the menu that day', details: null },
            },
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: rejectBackend, PAXAVER_API_US: rejectBackend };
    const res = await postTool(
      'change_lunch_order',
      { order_id: 'o1', items: [{ menu_item_id: 'item-9', menu_item_name: 'Gone', quantity: 1 }] },
      env,
    );
    const json = await res.json();
    const err = toolErrorOf(json);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.message).toBe('Item is not on the menu that day');
  });

  it.each([
    ['ORDER_FROZEN', 'past the ordering deadline'],
    ['LABELS_SENT', 'labels have already been sent'],
    ['ORDER_NOT_FINALIZED', 'Only a finalized order can be changed'],
    ['ORDER_PENDING', 'still being recorded'],
    ['PAYMENT_IN_PROGRESS', 'Paxaver app'],
  ])('change_lunch_order maps backend conflict code %s to a clear message', async (code, expected) => {
    const conflictBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/lunch/orders/o1/change') {
          return Response.json(
            { success: false, error: { code, message: 'backend detail', details: null } },
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: conflictBackend, PAXAVER_API_US: conflictBackend };
    const res = await postTool(
      'change_lunch_order',
      { order_id: 'o1', items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1 }] },
      env,
    );
    const json = await res.json();
    const err = toolErrorOf(json);
    expect(err.code).toBe('CONFLICT');
    expect(err.message).toContain(expected);
    expect(err.message).not.toContain('backend detail');
  });

  it('change_lunch_order INSUFFICIENT_BALANCE returns the top-up URL, never a payment link', async () => {
    const insufficientBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/lunch/orders/o1/change') {
          return Response.json(
            { success: false, error: { code: 'INSUFFICIENT_BALANCE', message: 'Wallet cannot cover the change' } },
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: insufficientBackend, PAXAVER_API_US: insufficientBackend };
    const res = await postTool(
      'change_lunch_order',
      { order_id: 'o1', items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1 }] },
      env,
    );
    const json = await res.json();
    const err = toolErrorOf(json);
    expect(err.code).toBe('INSUFFICIENT_FUNDS');
    expect(err.message).toContain('http://localhost:8787/wallet/top-up');
    expect(err.message).not.toContain('checkout.stripe.com');
  });

  it('a 200 awaiting_payment change response never relays paymentUrl', async () => {
    const splitBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/lunch/orders/o1/change') {
          return Response.json({
            data: {
              orderId: 'o1',
              status: 'awaiting_payment',
              itemTotalCents: 1200,
              deltaCents: 400,
              paymentUrl: 'https://checkout.stripe.com/c/pay/test-session',
            },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: splitBackend, PAXAVER_API_US: splitBackend };
    const res = await postTool(
      'change_lunch_order',
      { order_id: 'o1', items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1 }] },
      env,
    );
    const json = await res.json();
    const err = toolErrorOf(json);
    expect(err.message).toContain('Paxaver app');
    expect(JSON.stringify(json)).not.toContain('checkout.stripe.com');
  });

  it('change_lunch_order returns the wallet delta fields on success', async () => {
    const changeBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/lunch/orders/o1/change') {
          return Response.json({
            data: {
              orderId: 'o1',
              status: 'finalized',
              itemTotalCents: 900,
              grossItemTotalCents: 900,
              discountCents: 0,
              deltaCents: -200,
              unchanged: 0,
            },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: changeBackend, PAXAVER_API_US: changeBackend };
    const res = await postTool(
      'change_lunch_order',
      { order_id: 'o1', items: [{ menu_item_id: 'item-1', menu_item_name: 'Pizza', quantity: 1 }] },
      env,
    );
    const json = (await res.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    expect(json.result.structuredContent).toMatchObject({
      orderId: 'o1',
      status: 'finalized',
      itemTotalCents: 900,
      deltaCents: -200,
      unchanged: false,
    });
  });

  it('list_my_wallet_transactions hits /api/wallet/transactions with safe filters only', async () => {
    const c = await callTool('list_my_wallet_transactions', {
      student_id: 'student-1',
      type: 'payment',
      status: 'completed',
      start: '2026-09-01',
      end: '2026-09-30',
      per_page: 25,
      cursor: 'cur-1',
    });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/wallet/transactions');
    expect(c?.query.get('studentId')).toBe('student-1');
    expect(c?.query.get('type')).toBe('payment');
    expect(c?.query.get('status')).toBe('completed');
    expect(c?.query.get('start')).toBe('2026-09-01');
    expect(c?.query.get('end')).toBe('2026-09-30');
    expect(c?.query.get('perPage')).toBe('25');
    expect(c?.query.get('cursor')).toBe('cur-1');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.query.get('all')).toBeNull();
    expect(c?.body).toBeUndefined();
  });

  it('all_schools suppresses the school pin — the backend treats schoolSlug as an explicit scope', async () => {
    const c = await callTool('list_my_wallet_transactions', { all_schools: true });
    expect(c?.query.get('all')).toBe('1');
    expect(c?.query.get('schoolSlug')).toBeNull();
  });

  it('list_my_wallet_transactions allowlists fields, folds pagination, and adds the regional top-up URL', async () => {
    const txBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/wallet/transactions') {
          return Response.json({
            data: {
              transactions: [
                {
                  id: 'tx-1',
                  type: 'payment',
                  amountCents: -550,
                  balanceBeforeCents: 2000,
                  balanceAfterCents: 1450,
                  description: 'Lunch order',
                  paymentMethod: 'wallet',
                  status: 'completed',
                  createdAt: '2026-09-10T12:00:00Z',
                  updatedAt: '2026-09-10T12:00:00Z',
                  schoolSlug: 'test-school',
                  schoolName: 'Test School',
                  currency: 'CAD',
                  walletId: 'wallet-internal-1',
                  referenceId: 'cs_test_stripe_session',
                  cardFingerprint: 'fp_123',
                },
              ],
            },
            pagination: { perPage: 50, nextCursor: 'nc-2', hasMore: true },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: txBackend, PAXAVER_API_US: txBackend };
    const res = await postTool('list_my_wallet_transactions', {}, env);
    const json = (await res.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    const out = json.result.structuredContent;
    const rows = out.transactions as Record<string, unknown>[];
    expect(rows[0]).toEqual({
      id: 'tx-1',
      type: 'payment',
      amountCents: -550,
      balanceBeforeCents: 2000,
      balanceAfterCents: 1450,
      description: 'Lunch order',
      paymentMethod: 'wallet',
      status: 'completed',
      createdAt: '2026-09-10T12:00:00Z',
      updatedAt: '2026-09-10T12:00:00Z',
      schoolSlug: 'test-school',
      schoolName: 'Test School',
      currency: 'CAD',
    });
    expect(JSON.stringify(rows)).not.toContain('wallet-internal-1');
    expect(JSON.stringify(rows)).not.toContain('cs_test_');
    expect(JSON.stringify(rows)).not.toContain('fp_123');
    expect(out.nextCursor).toBe('nc-2');
    expect(out.hasMore).toBe(true);
    expect(out.topUpUrl).toBe('http://localhost:8787/wallet/top-up');
  });

  it('get_my_wallet_balance returns the regional static top-up page', async () => {
    const res = await postTool('get_my_wallet_balance', {});
    const json = (await res.json()) as {
      result: { structuredContent: { topUpUrl?: string } };
    };
    expect(json.result.structuredContent.topUpUrl).toBe('http://localhost:8787/wallet/top-up');
  });

  it('list_pending_approvals hits the school approvals route and pins the target school', async () => {
    const c = await callTool('list_pending_approvals', { school_slug: 'other-school' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/wallet/schools/other-school/wallet/approvals');
    expect(c?.query.get('schoolSlug')).toBe('other-school');
    expect(c?.body).toBeUndefined();
  });

  it('list_pending_approvals defaults to the active school', async () => {
    const c = await callTool('list_pending_approvals', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/wallet/schools/test-school/wallet/approvals');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
  });

  it('list_pending_approvals allowlists fields and adds the regional approve URL', async () => {
    const approvalsBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/wallet/schools/test-school/wallet/approvals') {
          calls.push({
            method: req.method,
            path: url.pathname,
            query: url.searchParams,
            body: undefined,
            idempotencyKey: req.headers.get('Idempotency-Key'),
          });
          return Response.json({
            success: true,
            data: [
              {
                id: 'ap-1',
                transactionType: 'cash_in',
                amountCents: 5000,
                description: 'Cash counted at the office',
                status: 'pending',
                requestedAt: '2026-12-01T10:00:00Z',
                requesterName: 'Sam Requester',
                targetName: 'Ada Treasurer',
                requesterIsCaller: false,
                targetIsCaller: false,
                callerIsItemTarget: false,
                itemCount: 1,
                items: [{ amountCents: 5000, note: null, targetName: 'Ada Treasurer' }],
                treasurerConfirmed: true,
                coordinatorConfirmed: false,
                treasurerConfirmerName: 'Tess Treasurer',
                coordinatorConfirmerName: null,
                requestedByUserId: 'user-internal-1',
                targetUserId: 'user-internal-2',
                treasurerConfirmedBy: 'user-internal-3',
                itemsJson: '{"secret":true}',
              },
            ],
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: approvalsBackend, PAXAVER_API_US: approvalsBackend };
    const res = await postTool('list_pending_approvals', {}, env);
    const json = (await res.json()) as {
      result: { structuredContent: { approvals: Record<string, unknown>[]; approveUrl?: string } };
    };
    const out = json.result.structuredContent;
    expect(out.approvals).toHaveLength(1);
    expect(out.approvals[0]).toEqual({
      id: 'ap-1',
      transactionType: 'cash_in',
      amountCents: 5000,
      description: 'Cash counted at the office',
      status: 'pending',
      requestedAt: '2026-12-01T10:00:00Z',
      requesterName: 'Sam Requester',
      targetName: 'Ada Treasurer',
      requesterIsCaller: false,
      targetIsCaller: false,
      callerIsItemTarget: false,
      itemCount: 1,
      items: [{ amountCents: 5000, note: null, targetName: 'Ada Treasurer' }],
      treasurerConfirmed: true,
      coordinatorConfirmed: false,
      treasurerConfirmerName: 'Tess Treasurer',
      coordinatorConfirmerName: null,
    });
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('user-internal');
    expect(serialized).not.toContain('itemsJson');
    expect(out.approveUrl).toBe('http://localhost:8787/test-school/financial#cash-approvals-section');
  });

  it('list_pending_approvals runs for a treasurer and is refused for other roles', async () => {
    const treasurerBackend = contextOverrideBackend({ permissions: ['treasurer'] });
    const treasurerEnv = { ...TEST_ENV, PAXAVER_API_CA: treasurerBackend, PAXAVER_API_US: treasurerBackend };
    const res = await postTool('list_pending_approvals', {}, treasurerEnv);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result?: unknown; error?: { message: string } };
    expect(json.error).toBeUndefined();
    expect(json.result).toBeDefined();

    const denied = await postTool('list_pending_approvals', {}, ENV, { token: EVENT_COORDINATOR_TOKEN });
    const deniedJson = await denied.json();
    const deniedErr = toolErrorOf(deniedJson);
    expect(deniedErr.code).toBe('FORBIDDEN');
    expect(deniedErr.message).toBe('You do not have permission to use this tool.');
    expect(calls.filter((c) => c.path.includes('/wallet/approvals'))).toEqual([]);
  });

  it('register_for_event maps to the paid /register route with an idempotency key', async () => {
    const c = await callTool('register_for_event', { event_id: 'e1', quantity: 2 });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events/e1/register');
    expect(c?.body).toEqual({ quantity: 2, school_slug: 'test-school' });
    expect(c?.idempotencyKey).toMatch(/^mcp-register_for_event-[0-9a-f]{64}$/);
    const policy = ALL_TOOLS.find((t) => t.name === 'register_for_event');
    expect(policy).toBeDefined();
  });

  it('register_for_event is annotated destructive: it can charge the wallet (#3805)', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'register_for_event');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('register_for_event insufficient funds returns the top-up URL, never a payment link', async () => {
    const insufficientBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/events/e1/register') {
          return new Response(
            JSON.stringify({ error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient balance' } }),
            {
              status: 422,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const res = await postTool(
      'register_for_event',
      { event_id: 'e1' },
      { ...TEST_ENV, PAXAVER_API_CA: insufficientBackend, PAXAVER_API_US: insufficientBackend },
    );
    const json = await res.json();
    expect(toolFailure(json).code).toBe('INSUFFICIENT_FUNDS');
    expect(toolFailure(json).message).toContain('http://localhost:8787/wallet/top-up');
    expect(toolFailure(json).message).not.toContain('checkout.stripe.com');
  });

  it('list_event_attendees hits /api/events/:id/tickets and strips contact and payment fields', async () => {
    const attendeeBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/events/e1/tickets') {
          calls.push({
            method: req.method,
            path: url.pathname,
            query: url.searchParams,
            body: undefined,
            idempotencyKey: req.headers.get('Idempotency-Key'),
          });
          return Response.json({
            data: [
              {
                id: 't1',
                eventId: 'e1',
                userId: 'user-other',
                email: 'parent@example.com',
                firstName: 'Ana',
                lastName: 'Lee',
                quantity: 2,
                totalCents: 1000,
                status: 'paid',
                checkedInAt: null,
                createdAt: '2026-09-01T10:00:00Z',
              },
            ],
            pagination: { perPage: 50, nextCursor: null, hasMore: false },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: attendeeBackend, PAXAVER_API_US: attendeeBackend };
    const res = await postTool('list_event_attendees', { event_id: 'e1', per_page: 10, offset: 5 }, env, {
      token: EVENT_COORDINATOR_TOKEN,
    });
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(`${call?.method} ${call?.path}`).toBe('GET /api/events/e1/tickets');
    expect(call?.query.get('schoolSlug')).toBe('test-school');
    expect(call?.query.get('perPage')).toBe('10');
    expect(call?.query.get('offset')).toBe('5');
    const json = (await res.json()) as {
      result: { structuredContent: { attendees: Record<string, unknown>[]; hasMore: boolean } };
    };
    expect(json.result.structuredContent.attendees[0]).toEqual({
      id: 't1',
      eventId: 'e1',
      firstName: 'Ana',
      lastName: 'Lee',
      quantity: 2,
      status: 'paid',
      checkedInAt: null,
    });
    expect(JSON.stringify(json.result.structuredContent)).not.toContain('parent@example.com');
    expect(JSON.stringify(json.result.structuredContent)).not.toContain('user-other');
    expect(JSON.stringify(json.result.structuredContent)).not.toContain('totalCents');
  });

  it('check_in_event_ticket posts to the ticket check-in route with an idempotency key', async () => {
    const c = await callTool('check_in_event_ticket', { ticket_id: 't1' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events/tickets/t1/check-in');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toBeUndefined();
    expect(c?.idempotencyKey).toMatch(/^mcp-check_in_event_ticket-[0-9a-f]{64}$/);
  });

  it('create_volunteer_shift posts the camelCase volunteerShiftCreateSchema body', async () => {
    const c = await callTool('create_volunteer_shift', {
      title: 'Setup crew',
      shift_date: '2026-10-15',
      start_time: '17:00',
      end_time: '19:00',
      event_id: 'e1',
      slots: 4,
      description: 'Set up tables',
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/volunteers/shifts');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({
      schoolSlug: 'test-school',
      eventId: 'e1',
      title: 'Setup crew',
      description: 'Set up tables',
      shiftDate: '2026-10-15',
      startTime: '17:00',
      endTime: '19:00',
      slots: 4,
    });
    expect(c?.idempotencyKey).toMatch(/^mcp-create_volunteer_shift-[0-9a-f]{64}$/);
  });

  it('list_shift_signups hits /api/volunteers/signups and strips ids and notes', async () => {
    const signupBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (req.method === 'GET' && url.pathname === '/api/volunteers/signups') {
          calls.push({
            method: req.method,
            path: url.pathname,
            query: url.searchParams,
            body: undefined,
            idempotencyKey: req.headers.get('Idempotency-Key'),
          });
          return Response.json({
            data: [
              {
                id: 'su-1',
                shiftId: 'sh-1',
                userId: 'user-other',
                status: 'signed_up',
                notes: 'bring the keys',
                checkedInAt: null,
                createdAt: '2026-12-01T10:00:00Z',
                shiftTitle: 'Setup crew',
                shiftDate: '2026-12-20',
                startTime: '08:00',
                endTime: '10:00',
                volunteerName: 'Ana Lee',
              },
            ],
            pagination: { perPage: 10, nextCursor: null, hasMore: true },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: signupBackend, PAXAVER_API_US: signupBackend };
    const res = await postTool('list_shift_signups', { per_page: 10, offset: 5 }, env);
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(`${call?.method} ${call?.path}`).toBe('GET /api/volunteers/signups');
    expect(call?.query.get('schoolSlug')).toBe('test-school');
    expect(call?.query.get('perPage')).toBe('10');
    expect(call?.query.get('offset')).toBe('5');
    expect(call?.idempotencyKey).toBeNull();
    const json = (await res.json()) as {
      result: { structuredContent: { signups: Record<string, unknown>[]; hasMore: boolean; perPage: number } };
    };
    expect(json.result.structuredContent.signups[0]).toEqual({
      id: 'su-1',
      shiftId: 'sh-1',
      shiftTitle: 'Setup crew',
      shiftDate: '2026-12-20',
      startTime: '08:00',
      endTime: '10:00',
      volunteerName: 'Ana Lee',
      status: 'signed_up',
      checkedInAt: null,
    });
    expect(json.result.structuredContent.hasMore).toBe(true);
    expect(json.result.structuredContent.perPage).toBe(10);
    const serialized = JSON.stringify(json.result.structuredContent);
    expect(serialized).not.toContain('user-other');
    expect(serialized).not.toContain('bring the keys');
    expect(serialized).not.toContain('createdAt');
  });

  it('check_in_volunteer posts to the signup check-in route with an idempotency key', async () => {
    const c = await callTool('check_in_volunteer', { signup_id: 'su-1' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/volunteers/signups/su-1/check-in');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toBeUndefined();
    expect(c?.idempotencyKey).toMatch(/^mcp-check_in_volunteer-[0-9a-f]{64}$/);
  });

  it('list_volunteer_requests hits /api/volunteers/requests and strips tenant ids', async () => {
    const requestBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (req.method === 'GET' && url.pathname === '/api/volunteers/requests') {
          calls.push({
            method: req.method,
            path: url.pathname,
            query: url.searchParams,
            body: undefined,
            idempotencyKey: req.headers.get('Idempotency-Key'),
          });
          return Response.json({
            data: [
              {
                id: 'vr-1',
                userId: 'user-other',
                userTenantId: 'user-ca-2',
                eventId: 'e1',
                status: 'pending',
                createdAt: '2026-12-10T10:00:00Z',
                eventName: 'Fun Fair',
                shiftTitle: 'Greeters',
                shiftDate: '2026-12-20',
                startTime: '09:00',
                endTime: '11:00',
                volunteerName: 'Ana Lee',
              },
            ],
            pagination: { perPage: 50, nextCursor: null, hasMore: false },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: requestBackend, PAXAVER_API_US: requestBackend };
    const res = await postTool('list_volunteer_requests', { per_page: 25 }, env);
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(`${call?.method} ${call?.path}`).toBe('GET /api/volunteers/requests');
    expect(call?.query.get('schoolSlug')).toBe('test-school');
    expect(call?.query.get('status')).toBeNull();
    expect(call?.query.get('perPage')).toBe('25');
    const json = (await res.json()) as {
      result: { structuredContent: { requests: Record<string, unknown>[]; hasMore: boolean } };
    };
    expect(json.result.structuredContent.requests[0]).toEqual({
      id: 'vr-1',
      eventId: 'e1',
      eventName: 'Fun Fair',
      status: 'pending',
      createdAt: '2026-12-10T10:00:00Z',
      volunteerName: 'Ana Lee',
    });
    expect(json.result.structuredContent.hasMore).toBe(false);
    const serialized = JSON.stringify(json.result.structuredContent);
    expect(serialized).not.toContain('user-other');
    expect(serialized).not.toContain('user-ca-2');
    expect(serialized).not.toContain('Greeters');
  });

  it('decide_volunteer_request posts the status decision to the request route', async () => {
    const c = await callTool('decide_volunteer_request', { volunteer_request_id: 'vr-1', status: 'approved' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/volunteers/requests/vr-1/status');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({ status: 'approved' });
    expect(c?.idempotencyKey).toMatch(/^mcp-decide_volunteer_request-[0-9a-f]{64}$/);
  });

  it('volunteer coordination tools are forbidden for a parent and an event coordinator', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['list_shift_signups', {}],
      ['check_in_volunteer', { signup_id: 'su-1' }],
      ['list_volunteer_requests', {}],
      ['decide_volunteer_request', { volunteer_request_id: 'vr-1', status: 'approved' }],
    ];
    const parentEnv = {
      ...ENV,
      PAXAVER_API_CA: contextOverrideBackend({ permissions: [] }),
      PAXAVER_API_US: contextOverrideBackend({ permissions: [] }),
    };
    for (const [name, args] of cases) {
      const asParent = await postTool(name, args, parentEnv);
      const parentErr = toolErrorOf(await asParent.json());
      expect(parentErr.code, `${name} as parent`).toBe('FORBIDDEN');
      expect(parentErr.message).toBe('You do not have permission to use this tool.');
      expect(
        calls.filter((call) => call.path !== '/api/users/me/context'),
        name,
      ).toEqual([]);

      const asEventCoordinator = await postTool(name, args, ENV, { token: EVENT_COORDINATOR_TOKEN });
      const eventErr = toolErrorOf(await asEventCoordinator.json());
      expect(eventErr.code, `${name} as event coordinator`).toBe('FORBIDDEN');
      expect(eventErr.message).toBe('You do not have permission to use this tool.');
      expect(
        calls.filter((call) => call.path !== '/api/users/me/context'),
        name,
      ).toEqual([]);
    }
  });

  it('volunteer coordination tools are hidden from tools/list for a parent and an event coordinator', async () => {
    const namesFor = async (token: string, env = ENV) => {
      const res = await request(
        app,
        'https://mcp.paxaver.test/mcp',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        },
        env,
      );
      const json = (await res.json()) as { result: { tools: { name: string }[] } };
      return json.result.tools.map((t) => t.name);
    };
    const coordinatorTools = [
      'list_shift_signups',
      'check_in_volunteer',
      'list_volunteer_requests',
      'decide_volunteer_request',
    ];
    const parentEnv = {
      ...ENV,
      PAXAVER_API_CA: contextOverrideBackend({ permissions: [] }),
      PAXAVER_API_US: contextOverrideBackend({ permissions: [] }),
    };
    const parentNames = await namesFor(FULL_TOKEN, parentEnv);
    const eventNames = await namesFor(EVENT_COORDINATOR_TOKEN);
    const coordinatorNames = await namesFor(FULL_TOKEN);
    for (const name of coordinatorTools) {
      expect(parentNames, `parent sees ${name}`).not.toContain(name);
      expect(eventNames, `event coordinator sees ${name}`).not.toContain(name);
      expect(coordinatorNames, `pac_cordinator sees ${name}`).toContain(name);
    }
  });

  it('a child credential cannot call the volunteer coordination tools', async () => {
    for (const [name, args] of [
      ['list_shift_signups', {}],
      ['check_in_volunteer', { signup_id: 'su-1' }],
      ['list_volunteer_requests', {}],
      ['decide_volunteer_request', { volunteer_request_id: 'vr-1', status: 'approved' }],
    ] as const) {
      const res = await postTool(name, args, ENV, { token: CHILD_TOKEN });
      const err = toolErrorOf(await res.json());
      expect(err.code, name).toBe('FORBIDDEN');
      expect(err.message).toContain('read-only child assistant');
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    }
  });

  it('list_event_contributions hits the parent contributions route', async () => {
    const c = await callTool('list_event_contributions', { event_id: 'e1' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/events/e1/contributions');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
  });

  it('list_event_contribution_roster hits the staff manage route and strips userId', async () => {
    const rosterBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        const url = new URL(req.url);
        if (url.pathname === '/api/events/e1/contributions/manage') {
          calls.push({
            method: req.method,
            path: url.pathname,
            query: url.searchParams,
            body: undefined,
            idempotencyKey: req.headers.get('Idempotency-Key'),
          });
          return Response.json({
            data: {
              booths: [{ id: 'b1', name: 'Main hall', sortOrder: 0, status: 'active' }],
              items: [
                {
                  id: 'i1',
                  boothId: 'b1',
                  name: 'Pasta trays',
                  description: null,
                  unit: 'tray',
                  quantityNeeded: 10,
                  pledgedQty: 4,
                  sortOrder: 0,
                  status: 'open',
                  pledges: [
                    {
                      id: 'p1',
                      itemId: 'i1',
                      userId: 'user-other',
                      quantity: 2,
                      note: 'Nut-free please',
                      status: 'pledged',
                      pledgerName: 'Ana Lee',
                      createdAt: '2026-11-01T10:00:00Z',
                      updatedAt: '2026-11-01T10:00:00Z',
                    },
                  ],
                },
              ],
            },
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: rosterBackend, PAXAVER_API_US: rosterBackend };
    const res = await postTool('list_event_contribution_roster', { event_id: 'e1' }, env);
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(`${call?.method} ${call?.path}`).toBe('GET /api/events/e1/contributions/manage');
    expect(call?.query.get('schoolSlug')).toBe('test-school');
    const json = (await res.json()) as {
      result: { structuredContent: { items: { pledges: Record<string, unknown>[] }[] } };
    };
    expect(json.result.structuredContent.items[0]?.pledges[0]).toEqual({
      id: 'p1',
      itemId: 'i1',
      quantity: 2,
      note: 'Nut-free please',
      status: 'pledged',
      pledgerName: 'Ana Lee',
      createdAt: '2026-11-01T10:00:00Z',
      updatedAt: '2026-11-01T10:00:00Z',
    });
    expect(JSON.stringify(json.result.structuredContent)).not.toContain('user-other');
  });

  it('pledge_event_contribution posts {quantity, note} to the item pledges route', async () => {
    const c = await callTool('pledge_event_contribution', {
      event_id: 'e1',
      item_id: 'item-1',
      quantity: 2,
      note: 'Two trays',
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events/e1/contributions/item-1/pledges');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({ quantity: 2, note: 'Two trays' });
    expect(c?.idempotencyKey).toMatch(/^mcp-pledge_event_contribution-[0-9a-f]{64}$/);
  });

  it('pledge_event_contribution surfaces the backend validation message', async () => {
    const fullBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/events/e1/contributions/item-1/pledges') {
          return Response.json(
            { success: false, error: { code: 'VALIDATION_ERROR', message: 'Item is full', details: null } },
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: fullBackend, PAXAVER_API_US: fullBackend };
    const res = await postTool('pledge_event_contribution', { event_id: 'e1', item_id: 'item-1', quantity: 1 }, env);
    const json = await res.json();
    expect(toolFailure(json)).toEqual({ code: 'VALIDATION_ERROR', message: 'Item is full', retryable: false });
  });

  it('cancel_my_contribution posts to the pledge cancel route', async () => {
    const c = await callTool('cancel_my_contribution', { event_id: 'e1', pledge_id: 'p1' });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events/e1/contributions/pledges/p1/cancel');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toBeUndefined();
    expect(c?.idempotencyKey).toMatch(/^mcp-cancel_my_contribution-[0-9a-f]{64}$/);
  });

  it('create_event_contribution_item posts the camelCase item body', async () => {
    const c = await callTool('create_event_contribution_item', {
      event_id: 'e1',
      name: 'Pasta trays',
      booth_id: 'b1',
      description: 'Feed 20',
      unit: 'tray',
      quantity_needed: 10,
      sort_order: 2,
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/events/e1/contributions/items');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({
      boothId: 'b1',
      name: 'Pasta trays',
      description: 'Feed 20',
      unit: 'tray',
      quantityNeeded: 10,
      sortOrder: 2,
    });
    expect(c?.idempotencyKey).toMatch(/^mcp-create_event_contribution_item-[0-9a-f]{64}$/);
  });

  it('update_event_contribution_item maps snake_case to camelCase and forwards nulls', async () => {
    const c = await callTool('update_event_contribution_item', {
      event_id: 'e1',
      item_id: 'i1',
      quantity_needed: null,
      booth_id: null,
      status: 'closed',
    });
    expect(`${c?.method} ${c?.path}`).toBe('PATCH /api/events/e1/contributions/items/i1');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({
      boothId: null,
      name: undefined,
      description: undefined,
      unit: undefined,
      quantityNeeded: null,
      sortOrder: undefined,
      status: 'closed',
    });
    expect(c?.idempotencyKey).toMatch(/^mcp-update_event_contribution_item-[0-9a-f]{64}$/);
  });

  it('create_event_contribution_booth and update_event_contribution_booth map to the booth routes', async () => {
    const created = await callTool('create_event_contribution_booth', { event_id: 'e1', name: 'Main hall' });
    expect(`${created?.method} ${created?.path}`).toBe('POST /api/events/e1/contributions/booths');
    expect(created?.body).toEqual({ name: 'Main hall', sortOrder: undefined });

    const updated = await callTool('update_event_contribution_booth', {
      event_id: 'e1',
      booth_id: 'b1',
      status: 'cancelled',
    });
    expect(`${updated?.method} ${updated?.path}`).toBe('PATCH /api/events/e1/contributions/booths/b1');
    expect(updated?.body).toEqual({ name: undefined, sortOrder: undefined, status: 'cancelled' });
    expect(updated?.idempotencyKey).toMatch(/^mcp-update_event_contribution_booth-[0-9a-f]{64}$/);
  });

  it('staff contribution tools are forbidden for a caller with no coordinator role', async () => {
    const parentEnv = {
      ...ENV,
      PAXAVER_API_CA: contextOverrideBackend({ permissions: [] }),
      PAXAVER_API_US: contextOverrideBackend({ permissions: [] }),
    };
    for (const [name, args] of [
      ['list_event_contribution_roster', { event_id: 'e1' }],
      ['create_event_contribution_item', { event_id: 'e1', name: 'Chairs' }],
      ['update_event_contribution_booth', { event_id: 'e1', booth_id: 'b1' }],
    ] as const) {
      const res = await postTool(name, args, parentEnv);
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json).code).toBe('FORBIDDEN');
      expect(toolErrorOf(json).message).toBe('You do not have permission to use this tool.');
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    }
  });

  it('an event coordinator can read the contribution roster and manage items', async () => {
    const res = await postTool('list_event_contribution_roster', { event_id: 'e1' }, ENV, {
      token: EVENT_COORDINATOR_TOKEN,
    });
    expect(res.status).toBe(200);
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(call?.path).toBe('/api/events/e1/contributions/manage');

    const write = await postTool('create_event_contribution_item', { event_id: 'e1', name: 'Chairs' }, ENV, {
      token: EVENT_COORDINATOR_TOKEN,
    });
    expect(write.status).toBe(200);
    const writeCall = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(`${writeCall?.method} ${writeCall?.path}`).toBe('POST /api/events/e1/contributions/items');
  });

  it('list_sports_meets hits /api/sports/meets with the school query', async () => {
    const c = await callTool('list_sports_meets', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/sports/meets');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.idempotencyKey).toBeNull();
  });

  it('get_sports_results hits /api/sports/meets/:id/board with the school query', async () => {
    const c = await callTool('get_sports_results', { meet_id: 'meet-1' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/sports/meets/meet-1/board');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.idempotencyKey).toBeNull();
  });

  it('get_sports_results requires meet_id', async () => {
    const res = await postTool('get_sports_results', {});
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(json.error).toEqual({ code: -32602, message: 'Missing required parameter(s): meet_id' });
    expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
  });

  it('list_school_programs hits /api/programs with the school query', async () => {
    const c = await callTool('list_school_programs', { program_type: 'after_school' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/programs');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.query.get('type')).toBe('after_school');
  });

  it('register_for_program posts camelCase programId/studentId', async () => {
    const c = await callTool('register_for_program', {
      program_id: 'p1',
      student_id: 'student-1',
      notes: 'Peanut allergy',
    });
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/programs/registrations');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.body).toEqual({ programId: 'p1', studentId: 'student-1', notes: 'Peanut allergy' });
    expect(c?.idempotencyKey).toMatch(/^mcp-register_for_program-[0-9a-f]{64}$/);
  });

  it('register_for_program maps payment_method to the camelCase paymentMethod', async () => {
    const c = await callTool('register_for_program', {
      program_id: 'p1',
      student_id: 'student-1',
      payment_method: 'card',
    });
    expect(c?.body).toEqual({ programId: 'p1', studentId: 'student-1', paymentMethod: 'card' });
  });

  it('register_for_program omits paymentMethod when payment_method is unset', async () => {
    const c = await callTool('register_for_program', { program_id: 'p1', student_id: 'student-1' });
    expect(c?.body).toEqual({ programId: 'p1', studentId: 'student-1' });
    expect(c?.body).not.toHaveProperty('paymentMethod');
  });

  it('register_for_program is annotated destructive: a priced program can charge the wallet (#4634)', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'register_for_program');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('register_for_program insufficient funds returns the top-up URL, never a payment link', async () => {
    const insufficientBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/programs/registrations' && req.method === 'POST') {
          return new Response(
            JSON.stringify({ error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient balance' } }),
            {
              status: 422,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        return recordingBackend.fetch(req);
      },
    };
    const res = await postTool(
      'register_for_program',
      { program_id: 'p1', student_id: 'student-1' },
      { ...TEST_ENV, PAXAVER_API_CA: insufficientBackend, PAXAVER_API_US: insufficientBackend },
    );
    const json = await res.json();
    expect(toolFailure(json).code).toBe('INSUFFICIENT_FUNDS');
    expect(toolFailure(json).message).toContain('http://localhost:8787/wallet/top-up');
    expect(toolFailure(json).message).not.toContain('checkout.stripe.com');
  });

  it('register_for_program rejects a student the caller does not own', async () => {
    const res = await postTool('register_for_program', { program_id: 'p1', student_id: 'other-student' });
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(toolErrorOf(json)).toEqual({
      code: 'FORBIDDEN',
      message: 'student_id is not permitted for this user',
      retryable: false,
    });
    expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
  });

  it('register_for_program rejects a student when the caller has no linked students', async () => {
    const env = {
      ...TEST_ENV,
      PAXAVER_API_CA: contextOverrideBackend({ studentIds: [] }),
      PAXAVER_API_US: contextOverrideBackend({ studentIds: [] }),
    };
    const res = await postTool('register_for_program', { program_id: 'p1', student_id: 'other-student' }, env);
    const json = (await res.json()) as { error: { code: number; message: string } };
    expect(toolErrorOf(json)).toEqual({
      code: 'FORBIDDEN',
      message: 'student_id is not permitted for this user',
      retryable: false,
    });
    expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
  });

  it('list_program_registrations hits /api/programs/registrations with the optional program filter', async () => {
    const c = await callTool('list_program_registrations', { program_id: 'p1' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/programs/registrations');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
    expect(c?.query.get('programId')).toBe('p1');
  });

  it('cancel_program_registration and admit_program_registration post to the registration routes', async () => {
    const cancel = await callTool('cancel_program_registration', { registration_id: 'reg-1' });
    expect(`${cancel?.method} ${cancel?.path}`).toBe('POST /api/programs/registrations/reg-1/cancel');
    expect(cancel?.idempotencyKey).toMatch(/^mcp-cancel_program_registration-[0-9a-f]{64}$/);

    const admit = await callTool('admit_program_registration', { registration_id: 'reg-2' });
    expect(`${admit?.method} ${admit?.path}`).toBe('POST /api/programs/registrations/reg-2/admit');
    expect(admit?.query.get('schoolSlug')).toBe('test-school');
    expect(admit?.idempotencyKey).toMatch(/^mcp-admit_program_registration-[0-9a-f]{64}$/);
  });

  it('list_fundraising_campaigns hits /api/fundraising with the school query', async () => {
    const c = await callTool('list_fundraising_campaigns', {});
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/fundraising');
    expect(c?.query.get('schoolSlug')).toBe('test-school');
  });

  it('list_fundraising_campaigns allowlists fields and computes percent like the backend progress route', async () => {
    const campaignBackend = {
      async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
        const req = typeof request === 'string' ? new Request(request, init) : request;
        if (new URL(req.url).pathname === '/api/fundraising') {
          return Response.json({
            data: [
              {
                id: 'camp-1',
                schoolSlug: 'test-school',
                name: 'Spring Gala',
                description: 'Annual gala',
                goalCents: 50000,
                markupPercent: 10,
                raisedCents: 12500,
                startDate: '2026-03-01',
                endDate: '2026-05-31',
                isActive: 1,
                createdAt: '2026-02-01T00:00:00Z',
              },
              {
                id: 'camp-2',
                schoolSlug: 'test-school',
                name: 'No goal drive',
                description: null,
                goalCents: null,
                markupPercent: 0,
                raisedCents: 4200,
                startDate: null,
                endDate: null,
                isActive: 1,
                createdAt: '2026-02-02T00:00:00Z',
              },
              {
                id: 'camp-3',
                schoolSlug: 'test-school',
                name: 'Over goal',
                description: null,
                goalCents: 10000,
                markupPercent: 0,
                raisedCents: 15000,
                startDate: null,
                endDate: null,
                isActive: 1,
                createdAt: '2026-02-03T00:00:00Z',
              },
            ],
          });
        }
        return recordingBackend.fetch(req);
      },
    };
    const env = { ...TEST_ENV, PAXAVER_API_CA: campaignBackend, PAXAVER_API_US: campaignBackend };
    const res = await postTool('list_fundraising_campaigns', {}, env);
    const json = (await res.json()) as {
      result: { structuredContent: { campaigns: Record<string, unknown>[] } };
    };
    const rows = json.result.structuredContent.campaigns;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      id: 'camp-1',
      name: 'Spring Gala',
      description: 'Annual gala',
      goalCents: 50000,
      raisedCents: 12500,
      percent: 25,
      startDate: '2026-03-01',
      endDate: '2026-05-31',
    });
    // percent is null without a goal and can pass 100 — same rule as the
    // backend /api/fundraising/:id/progress route.
    expect(rows[1]?.percent).toBeNull();
    expect(rows[1]?.goalCents).toBeNull();
    expect(rows[2]?.percent).toBe(150);
    const serialized = JSON.stringify(json.result.structuredContent);
    expect(serialized).not.toContain('markupPercent');
    expect(serialized).not.toContain('isActive');
    expect(serialized).not.toContain('createdAt');
  });

  it('donate_to_campaign posts the snake_case body to /api/donations once confirmed', async () => {
    const env = { ...ENV, INTERNAL_SERVICE_SECRET: 'test-internal-secret' };
    const meta = { _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } } };
    const args = { campaign_id: 'camp-1', amount_cents: 2500 };
    const first = await postTool('donate_to_campaign', args, env, { sessionId: 's-donate', extra: meta });
    const firstJson = (await first.json()) as { result?: { requestState?: string } };
    const requestState = firstJson.result?.requestState;
    expect(requestState).toBeTruthy();

    await postTool('donate_to_campaign', args, env, {
      sessionId: 's-donate',
      id: 9,
      extra: {
        ...meta,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
    });
    const c = calls.filter((call) => call.path !== '/api/users/me/context').at(-1);
    expect(`${c?.method} ${c?.path}`).toBe('POST /api/donations');
    expect(c?.body).toEqual({ school_slug: 'test-school', campaign_id: 'camp-1', amount_cents: 2500 });
    expect(c?.idempotencyKey).toMatch(/^mcp-donate_to_campaign-[0-9a-f]{64}$/);
  });

  it('donate_to_campaign retry with the same session and id reuses the idempotency key', async () => {
    const env = { ...ENV, INTERNAL_SERVICE_SECRET: 'test-internal-secret' };
    const meta = { _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } } };
    const args = { campaign_id: 'camp-1', amount_cents: 2500 };
    const first = await postTool('donate_to_campaign', args, env, { sessionId: 's-donate', extra: meta });
    const requestState = ((await first.json()) as { result?: { requestState?: string } }).result?.requestState;
    const accept = {
      sessionId: 's-donate',
      id: 9,
      extra: {
        ...meta,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
    };
    await postTool('donate_to_campaign', args, env, accept);
    const keyA = calls.filter((call) => call.path === '/api/donations').at(-1)?.idempotencyKey;
    // A client retry after a timeout resends the same request — same
    // session, same JSON-RPC id, same arguments — so the backend sees the
    // same key and replays instead of debiting twice.
    await postTool('donate_to_campaign', args, env, accept);
    const keyB = calls.filter((call) => call.path === '/api/donations').at(-1)?.idempotencyKey;
    expect(keyA).toBeTruthy();
    expect(keyB).toBe(keyA);
  });

  it('pac_cordinator-only program tools are forbidden for an event coordinator', async () => {
    for (const name of ['list_program_registrations', 'admit_program_registration', 'create_volunteer_shift']) {
      const res = await postTool(
        name,
        { registration_id: 'reg-1', title: 'x', shift_date: '2026-10-01', start_time: '09:00', end_time: '10:00' },
        ENV,
        { token: EVENT_COORDINATOR_TOKEN },
      );
      const json = (await res.json()) as { error: { code: number; message: string } };
      expect(toolErrorOf(json).code).toBe('FORBIDDEN');
      expect(calls.filter((call) => call.path !== '/api/users/me/context')).toEqual([]);
    }
  });

  it('event staff tools are reachable for an event coordinator', async () => {
    const res = await postTool('list_event_attendees', { event_id: 'e1' }, ENV, { token: EVENT_COORDINATOR_TOKEN });
    expect(res.status).toBe(200);
    const call = calls.filter((c) => c.path !== '/api/users/me/context').at(-1);
    expect(call?.path).toBe('/api/events/e1/tickets');
  });
});

describe('idempotency key', () => {
  const args = { order_id: 'o1', tip_cents: 100 };

  it('a resent call in the same session gets the same key', async () => {
    const a = await callTool('pay_lunch_order_draft', args, { id: 7, sessionId: 's-1' });
    const b = await callTool('pay_lunch_order_draft', { tip_cents: 100, order_id: 'o1' }, { id: 7, sessionId: 's-1' });
    expect(a?.idempotencyKey).toMatch(/^mcp-pay_lunch_order_draft-[0-9a-f]{64}$/);
    expect(b?.idempotencyKey).toBe(a?.idempotencyKey);
  });

  it('a retry with a new JSON-RPC id or session gets the same key', async () => {
    const base = (await callTool('pay_lunch_order_draft', args, { id: 7, sessionId: 's-1' }))?.idempotencyKey;
    const otherId = (await callTool('pay_lunch_order_draft', args, { id: 8, sessionId: 's-1' }))?.idempotencyKey;
    const otherSession = (await callTool('pay_lunch_order_draft', args, { id: 7, sessionId: 's-2' }))?.idempotencyKey;
    expect(new Set([base, otherId, otherSession]).size).toBe(1);
  });

  it('different arguments give a different key', async () => {
    const base = (await callTool('pay_lunch_order_draft', args))?.idempotencyKey;
    const otherArgs = (await callTool('pay_lunch_order_draft', { ...args, tip_cents: 101 }))?.idempotencyKey;
    expect(otherArgs).not.toBe(base);
  });

  it('without a session id, a retry of the same call shares a key', async () => {
    const a = (await callTool('pay_lunch_order_draft', args))?.idempotencyKey;
    const b = (await callTool('pay_lunch_order_draft', args))?.idempotencyKey;
    expect(a).toBeTruthy();
    expect(b).toBe(a);
  });

  it('a request_id names the operation: same id shares a key, a new id does not', async () => {
    const first = await callTool('pay_lunch_order_draft', { ...args, request_id: 'pay-1' }, { id: 7 });
    const retry = await callTool(
      'pay_lunch_order_draft',
      { ...args, request_id: 'pay-1' },
      { id: 9, sessionId: 's-9' },
    );
    const second = await callTool('pay_lunch_order_draft', { ...args, request_id: 'pay-2' }, { id: 7 });
    expect(retry?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it('a request_id is not forwarded to the backend', async () => {
    const c = await callTool('pay_lunch_order_draft', { ...args, request_id: 'pay-1' });
    expect(c?.body).not.toHaveProperty('request_id');
    expect(c?.body).toEqual({ tipCents: 100, walletOnly: true });
  });

  it('the key bucket is 10 minutes: one bucket shares a key, the next bucket does not', async () => {
    const ctx = { userId: 'u-1' };
    const boundary = 1000 * IDEMPOTENCY_BUCKET_MS; // start of a bucket
    const inBucket = await makeIdempotencyKey('pay_lunch_order_draft', args, ctx, boundary);
    const lateInBucket = await makeIdempotencyKey(
      'pay_lunch_order_draft',
      args,
      ctx,
      boundary + IDEMPOTENCY_BUCKET_MS - 1,
    );
    const nextBucket = await makeIdempotencyKey('pay_lunch_order_draft', args, ctx, boundary + IDEMPOTENCY_BUCKET_MS);
    expect(lateInBucket).toBe(inBucket);
    expect(nextBucket).not.toBe(inBucket);
  });

  it('an empty request_id falls back to the bucket key instead of one shared key', async () => {
    const ctx = { userId: 'u-1' };
    const bucketKey = await makeIdempotencyKey('pay_lunch_order_draft', { ...args }, ctx, 0);
    const emptyKey = await makeIdempotencyKey('pay_lunch_order_draft', { ...args, request_id: '' }, ctx, 0);
    const otherEmpty = await makeIdempotencyKey('pay_lunch_order_draft', { order_id: 'o2', request_id: '' }, ctx, 0);
    expect(emptyKey).not.toBe(otherEmpty);
    expect(emptyKey).not.toBe(bucketKey);
  });

  it('a request_id key ignores the bucket and the arguments', async () => {
    const ctx = { userId: 'u-1' };
    const a = await makeIdempotencyKey('pay_lunch_order_draft', { request_id: 'r', tip_cents: 1 }, ctx, 0);
    const b = await makeIdempotencyKey('pay_lunch_order_draft', { request_id: 'r', tip_cents: 2 }, ctx, 10 ** 12);
    expect(b).toBe(a);
  });

  it('non-Latin-1 arguments give a valid header value', async () => {
    const c = await callTool(
      'create_school_event',
      { name: 'Fête 🎉 '.repeat(40), event_date: '2026-10-15' },
      { sessionId: 's-1' },
    );
    expect(c?.path).toBe('/api/events');
    expect(c?.idempotencyKey).toMatch(/^mcp-create_school_event-[0-9a-f]{64}$/);
  });

  it('read-only tools send no key', async () => {
    const c = await callTool('get_my_wallet_balance', {}, { sessionId: 's-1' });
    expect(c?.idempotencyKey).toBeNull();
  });
});

describe('quick picks', () => {
  it('get_quick_picks reads the quick-picks window with a 14-day default end', async () => {
    const c = await callTool('get_quick_picks', { start_date: '2026-10-01' });
    expect(`${c?.method} ${c?.path}`).toBe('GET /api/lunch/orders/quick-picks');
    expect(Object.fromEntries(c?.query ?? [])).toEqual({
      studentId: 'student-1',
      schoolSlug: 'test-school',
      startDate: '2026-10-01',
      endDate: '2026-10-14',
    });
  });

  it.each([
    [{ start_date: '2026-02-30' }],
    [{ start_date: '2026-10-10', end_date: '2026-10-09' }],
    [{ start_date: 'tomorrow' }],
  ])('get_quick_picks rejects bad dates %j', async (args) => {
    const res = await postTool('get_quick_picks', args);
    const json = (await res.json()) as { error: { code: number } };
    expect(json.error.code).toBe(-32602);
    expect(calls.some((c) => c.path.includes('quick-picks'))).toBe(false);
  });
});
