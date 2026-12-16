/**
 * Issue #5112: the school menu-setup admin tools.
 *
 * - copy_menu_month reads the school menu calendar once, maps each
 *   source day onto the same weekday/week of the target month, skips
 *   closed days and dates past the ordering horizon itself (the clone
 *   route does neither), and fans out one clone call per remaining day.
 * - schedule_menu_pattern posts the pattern in the backend's camelCase
 *   shape to /api/schools/:slug/menu/daily/pattern.
 * - publish_menu is gated by a server-enforced elicitation confirmation
 *   bound to user, tool, school, publish day and the day's menu size —
 *   no confirmation, no publish call.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';

const ELICIT_META = {
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

interface BackendCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
}

const calls: BackendCall[] = [];

/** Calendar payload the stub serves for the menu calendar route. */
let calendarPayload: Record<string, unknown> = {};
let publishStatus = 200;
/** Menu item count the publish gate's calendar read reports for today. */
let todayItemCount = 0;

const menuBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    let body: BackendCall['body'];
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      body = undefined;
    }
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, body });

    if (url.pathname === '/api/users/me/context') return mockBackend.fetch(req);

    if (url.pathname === '/api/schools/test-school/menu/daily/calendar') {
      const today = new Date().toISOString().slice(0, 10);
      const start = url.searchParams.get('startDate');
      const end = url.searchParams.get('endDate');
      // The publish gate reads only today; copy_menu_month reads a
      // two-month span. Serve the configured calendar inside the range.
      const inRange = start && end && start <= end;
      const scoped =
        inRange && start === end && end === today
          ? { calendar: { [today]: { restaurantId: 'r1', items: Array(todayItemCount).fill({}) } } }
          : { calendar: 'calendar' in calendarPayload ? calendarPayload.calendar : {} };
      return Response.json({
        data: {
          ...scoped,
          closedDays: calendarPayload.closedDays ?? {},
          orderingWindow: calendarPayload.orderingWindow ?? { maxDate: null },
        },
      });
    }

    if (url.pathname === '/api/menu/daily/clone') {
      return Response.json({
        data: {
          sourceDate: body?.sourceDate,
          targetDate: null,
          targetDates: body?.targetDates,
          created: 2,
          skipped: 1,
          perDateResults: ((body?.targetDates as string[] | undefined) ?? []).map((d) => ({
            targetDate: d,
            created: 2,
            skipped: 1,
          })),
        },
      });
    }

    if (url.pathname === '/api/schools/test-school/menu/daily/pattern') {
      return Response.json({
        data: {
          window: body?.window,
          endDate: body?.endDate,
          datesWritten: 4,
          created: 8,
          updated: 0,
          unchanged: 0,
          skippedClosed: [],
          skippedBeyondHorizon: [],
          replace: false,
          removedCount: 0,
          keptCount: 0,
          keptDates: [],
          perDate: [{ menuDate: '2026-12-07', created: 2, updated: 0, unchanged: 0 }],
        },
      });
    }

    if (url.pathname === '/api/schools/test-school/publish') {
      if (publishStatus !== 200) {
        return Response.json(
          { success: false, error: { code: 'CONFLICT', message: 'already published today' } },
          { status: publishStatus },
        );
      }
      return Response.json({
        data: {
          schoolSlug: 'test-school',
          publishedAt: '2026-12-01T12:00:00.000Z',
          reports: { generated: 3, errors: [] },
          labels: { marked: 5 },
          cleanup: { cancelled: 1 },
          calendar: { events: 2, menuDays: 10, cdnMonths: 1 },
          caches: { userCalendarsInvalidated: 4 },
        },
      });
    }

    return mockBackend.fetch(req);
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: menuBackend, PAXAVER_API_US: menuBackend };
const PUBLISH_ENV = { ...ENV, INTERNAL_SERVICE_SECRET: 'test-internal-secret' };
// TEST_ENV carries no INTERNAL_SERVICE_SECRET — the publish gate must fail closed.
const NO_SECRET_ENV = ENV;

function mcpPost(
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  env: Record<string, unknown> = ENV,
) {
  return request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, ...extra },
      }),
    },
    env,
  );
}

async function rpcError(res: Response): Promise<{ code: number; message: string }> {
  const json = (await res.json()) as { error?: { code: number; message: string } };
  return json.error ?? { code: 0, message: '' };
}

async function toolData(res: Response): Promise<Record<string, unknown>> {
  const json = (await res.json()) as { result?: { structuredContent?: Record<string, unknown> } };
  return json.result?.structuredContent ?? {};
}

const backendCallsTo = (fragment: string) => calls.filter((c) => `${c.method} ${c.path}`.includes(fragment));

beforeEach(() => {
  calls.length = 0;
  calendarPayload = {};
  publishStatus = 200;
  todayItemCount = 0;
});

describe('copy_menu_month', () => {
  // November 2026 menu days; December 2026 starts on a Tuesday.
  const novemberCalendar = {
    calendar: {
      '2026-11-02': { restaurantId: 'r1', items: [{}] }, // Monday, week 1
      '2026-11-03': { restaurantId: 'r1', items: [{}] }, // Tuesday, week 1
      '2026-11-04': { restaurantId: 'r1', items: [{}] }, // Wednesday, week 1
      '2026-11-09': { restaurantId: 'r1', items: [{}] }, // Monday, week 2
      '2026-11-30': { restaurantId: 'r1', items: [{}] }, // Monday, week 5 — December has no 5th Monday
      '2026-12-05': { restaurantId: 'r1', items: [{}] }, // in range but outside the source month
    },
    closedDays: { '2026-12-01': 'closed' },
    orderingWindow: { maxDate: '2026-12-10' },
  };

  it('maps each source day to the same weekday/week and clones it', async () => {
    calendarPayload = novemberCalendar;
    const res = await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    expect(res.status).toBe(200);
    const out = await toolData(res);
    expect(out.schoolSlug).toBe('test-school');

    const clones = backendCallsTo('/api/menu/daily/clone');
    // 11-02→12-07 and 11-04→12-02 clone; 11-03 hits the closed 12-01,
    // 11-09 maps past the horizon (12-14 > 12-10), 11-30 has no 5th
    // Monday in December, and 12-05 is not a source day.
    expect(clones.map((c) => c.body?.sourceDate)).toEqual(['2026-11-02', '2026-11-04']);
    expect(clones[0]?.body).toMatchObject({ targetDates: ['2026-12-07'] });
    expect(clones[0]?.query.get('schoolSlug')).toBe('test-school');
    expect(clones[1]?.body).toMatchObject({ targetDates: ['2026-12-02'] });

    expect(out.results).toEqual([
      { sourceDate: '2026-11-02', targetDate: '2026-12-07', created: 2, skipped: 1 },
      { sourceDate: '2026-11-04', targetDate: '2026-12-02', created: 2, skipped: 1 },
    ]);
    expect(out.skipped).toEqual([
      { sourceDate: '2026-11-03', targetDate: '2026-12-01', reason: 'closed_day' },
      { sourceDate: '2026-11-09', targetDate: '2026-12-14', reason: 'beyond_ordering_horizon' },
      { sourceDate: '2026-11-30', targetDate: null, reason: 'no_matching_date' },
    ]);
    expect(out.failed).toEqual([]);
    expect(out.totals).toEqual({ created: 4, skipped: 2, failed: 0 });
  });

  it('forwards restaurant_id to the calendar read and every clone', async () => {
    calendarPayload = novemberCalendar;
    await mcpPost('copy_menu_month', {
      source_month: '2026-11',
      target_month: '2026-12',
      restaurant_id: 'r9',
    });
    const calendar = backendCallsTo('/menu/daily/calendar')[0];
    expect(calendar?.query.get('restaurantId')).toBe('r9');
    for (const clone of backendCallsTo('/api/menu/daily/clone')) {
      expect(clone.body).toMatchObject({ restaurantId: 'r9' });
    }
  });

  it('reads the calendar once for the two-month span', async () => {
    calendarPayload = novemberCalendar;
    await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    const calendars = backendCallsTo('/menu/daily/calendar');
    expect(calendars).toHaveLength(1);
    expect(calendars[0]?.query.get('startDate')).toBe('2026-11-01');
    expect(calendars[0]?.query.get('endDate')).toBe('2026-12-31');
  });

  it('rejects the same month for source and target', async () => {
    const res = await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-11' });
    expect((await rpcError(res)).code).toBe(-32602);
    expect(backendCallsTo('/menu/daily/calendar')).toHaveLength(0);
  });

  it('rejects a malformed month', async () => {
    const res = await mcpPost('copy_menu_month', { source_month: 'November', target_month: '2026-12' });
    expect((await rpcError(res)).code).toBe(-32602);
    expect(backendCallsTo('/menu/daily/calendar')).toHaveLength(0);
  });

  it('asks for the months through elicitation when the client supports it', async () => {
    const res = await mcpPost('copy_menu_month', {}, { _meta: ELICIT_META });
    const json = (await res.json()) as { result?: { resultType?: string } };
    expect(json.result?.resultType).toBe('input_required');
    expect(backendCallsTo('/menu/daily/calendar')).toHaveLength(0);
  });

  it('fails closed when the calendar cannot be read', async () => {
    calendarPayload = { calendar: null };
    const res = await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    expect((await rpcError(res)).code).toBe(-32602);
    expect(backendCallsTo('/api/menu/daily/clone')).toHaveLength(0);
  });
});

describe('schedule_menu_pattern', () => {
  it('posts the pattern in the backend camelCase shape', async () => {
    const res = await mcpPost('schedule_menu_pattern', {
      window: 'weekly',
      end_date: '2026-12-31',
      anchors: [
        {
          date: '2026-12-07',
          items: [
            {
              restaurant_id: 'r1',
              menu_item_id: 'm1',
              available_qty: 30,
              notes: 'pizza day',
              order_deadline_utc: '2026-12-06T23:00:00-05:00',
            },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);
    const call = backendCallsTo('/menu/daily/pattern')[0];
    expect(call?.method).toBe('POST');
    expect(call?.path).toBe('/api/schools/test-school/menu/daily/pattern');
    expect(call?.body).toEqual({
      window: 'weekly',
      endDate: '2026-12-31',
      anchors: [
        {
          date: '2026-12-07',
          items: [
            {
              restaurantId: 'r1',
              menuItemId: 'm1',
              availableQty: 30,
              notes: 'pizza day',
              orderDeadlineUtc: '2026-12-06T23:00:00-05:00',
            },
          ],
        },
      ],
    });
    // `replace` is deliberately not exposed — it deletes rows.
    expect(call?.body).not.toHaveProperty('replace');
  });

  it('omits unset optional item fields', async () => {
    await mcpPost('schedule_menu_pattern', {
      window: 'daily',
      end_date: '2026-12-10',
      anchors: [{ date: '2026-12-07', items: [{ restaurant_id: 'r1', menu_item_id: 'm1' }] }],
    });
    const call = backendCallsTo('/menu/daily/pattern')[0];
    const items = (call?.body?.anchors as Array<{ items: Record<string, unknown>[] }>)?.[0]?.items ?? [];
    expect(items).toEqual([{ restaurantId: 'r1', menuItemId: 'm1' }]);
  });
});

describe('publish_menu', () => {
  const publishCalls = () => backendCallsTo('/publish');

  async function askPublishConfirmation(args: Record<string, unknown> = {}): Promise<string> {
    const res = await mcpPost('publish_menu', args, { _meta: ELICIT_META }, PUBLISH_ENV);
    const json = (await res.json()) as {
      result?: { resultType?: string; requestState?: string; inputRequests?: Record<string, unknown> };
    };
    expect(json.result?.resultType).toBe('input_required');
    return json.result?.requestState ?? '';
  }

  it('refuses without elicitation support — no publish call', async () => {
    const res = await mcpPost('publish_menu', {}, {}, PUBLISH_ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toMatch(/Paxaver app/i);
    expect(publishCalls()).toHaveLength(0);
  });

  it('asks for confirmation naming the school and day — no publish yet', async () => {
    todayItemCount = 4;
    const res = await mcpPost('publish_menu', {}, { _meta: ELICIT_META }, PUBLISH_ENV);
    const json = (await res.json()) as {
      result?: {
        resultType?: string;
        inputRequests?: Record<string, { params?: { message?: string; requestedSchema?: unknown } }>;
      };
    };
    expect(json.result?.resultType).toBe('input_required');
    const req = json.result?.inputRequests?.confirm_publish;
    expect(req?.params?.message).toContain('test-school');
    expect(req?.params?.message).toContain('4 menu items');
    expect(req?.params?.requestedSchema).toMatchObject({ required: ['confirm'] });
    expect(publishCalls()).toHaveLength(0);
  });

  it('an accepted confirmation publishes once', async () => {
    const requestState = await askPublishConfirmation();
    const res = await mcpPost(
      'publish_menu',
      {},
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_publish: { action: 'accept', content: { confirm: true } } },
      },
      PUBLISH_ENV,
    );
    expect(res.status).toBe(200);
    const out = await toolData(res);
    expect(out.schoolSlug).toBe('test-school');
    expect(out.cleanup).toMatchObject({ cancelled: 1 });
    expect(publishCalls()).toHaveLength(1);
    expect(publishCalls()[0]?.method).toBe('POST');
  });

  it.each([
    ['a declined confirmation', { confirm_publish: { action: 'decline' } }],
    ['an accept without confirm: true', { confirm_publish: { action: 'accept', content: { confirm: false } } }],
    ['a retry with no response', undefined],
  ])('%s does not publish', async (_label, inputResponses) => {
    const requestState = await askPublishConfirmation();
    const res = await mcpPost('publish_menu', {}, { _meta: ELICIT_META, requestState, inputResponses }, PUBLISH_ENV);
    expect((await rpcError(res)).code).toBe(-32602);
    expect(publishCalls()).toHaveLength(0);
  });

  it('a confirmation does not survive a change in the day’s menu size', async () => {
    const requestState = await askPublishConfirmation();
    todayItemCount = 9; // the calendar read now reports a different count
    const res = await mcpPost(
      'publish_menu',
      {},
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_publish: { action: 'accept', content: { confirm: true } } },
      },
      PUBLISH_ENV,
    );
    expect((await rpcError(res)).code).toBe(-32602);
    expect(publishCalls()).toHaveLength(0);
  });

  it('fails closed when the server has no signing secret', async () => {
    const res = await mcpPost('publish_menu', {}, { _meta: ELICIT_META }, NO_SECRET_ENV);
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toMatch(/Paxaver app/i);
    expect(publishCalls()).toHaveLength(0);
  });

  it('surfaces the backend once-per-day conflict', async () => {
    publishStatus = 409;
    const requestState = await askPublishConfirmation();
    publishStatus = 409;
    const res = await mcpPost(
      'publish_menu',
      {},
      {
        _meta: ELICIT_META,
        requestState,
        inputResponses: { confirm_publish: { action: 'accept', content: { confirm: true } } },
      },
      PUBLISH_ENV,
    );
    expect((await rpcError(res)).code).toBe(-32003);
  });
});
