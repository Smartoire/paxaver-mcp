/**
 * Issue #5112: the school menu-setup admin tools.
 *
 * - copy_menu_month reads the school menu calendar once, maps each
 *   source day onto the same weekday/week of the target month, skips
 *   closed days and dates past the ordering horizon itself (the clone
 *   route does neither), and fans out one clone call per remaining day.
 * - schedule_menu_pattern posts the pattern in the backend's camelCase
 *   shape to /api/schools/:slug/menu/daily/pattern, and a malformed
 *   anchors argument fails with -32602 naming the field.
 *
 * Publishing the menu is not an MCP tool; it stays in the Paxaver app.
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
  idempotencyKey: string | null;
}

const calls: BackendCall[] = [];

/** Calendar payload the stub serves for the menu calendar route. */
let calendarPayload: Record<string, unknown> = {};

/** sourceDate -> HTTP status the clone stub answers with (default 200). */
let cloneFailures: Record<string, number> = {};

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
    calls.push({
      method: req.method,
      path: url.pathname,
      query: url.searchParams,
      body,
      idempotencyKey: req.headers.get('Idempotency-Key'),
    });

    if (url.pathname === '/api/users/me/context') return mockBackend.fetch(req);

    if (url.pathname === '/api/schools/test-school/menu/daily/calendar') {
      const scoped = { calendar: 'calendar' in calendarPayload ? calendarPayload.calendar : {} };
      return Response.json({
        data: {
          ...scoped,
          closedDays: calendarPayload.closedDays ?? {},
          orderingWindow: calendarPayload.orderingWindow ?? { maxDate: null },
        },
      });
    }

    if (url.pathname === '/api/menu/daily/clone') {
      const failure = cloneFailures[String(body?.sourceDate)];
      if (failure !== undefined) {
        return Response.json({ error: 'clone failed' }, { status: failure });
      }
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

    return mockBackend.fetch(req);
  },
};

// States are signed with INTERNAL_SERVICE_SECRET only (#5086).
const ENV = {
  ...TEST_ENV,
  INTERNAL_SERVICE_SECRET: 'test-internal-secret',
  PAXAVER_API_CA: menuBackend,
  PAXAVER_API_US: menuBackend,
};

function mcpPost(name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) {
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
    ENV,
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
  cloneFailures = {};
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

  // Six cloneable days — enough to span two parallel groups of four.
  const sixDayCalendar = {
    calendar: {
      '2026-11-02': { restaurantId: 'r1', items: [{}] },
      '2026-11-03': { restaurantId: 'r1', items: [{}] },
      '2026-11-04': { restaurantId: 'r1', items: [{}] },
      '2026-11-09': { restaurantId: 'r1', items: [{}] },
      '2026-11-10': { restaurantId: 'r1', items: [{}] },
      '2026-11-11': { restaurantId: 'r1', items: [{}] },
    },
    closedDays: {},
    orderingWindow: { maxDate: '2026-12-31' },
  };

  it('sends a per-source-date Idempotency-Key on every clone', async () => {
    calendarPayload = novemberCalendar;
    await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    const clones = backendCallsTo('/api/menu/daily/clone');
    expect(clones).toHaveLength(2);
    for (const clone of clones) {
      const sourceDate = String(clone.body?.sourceDate);
      expect(clone.idempotencyKey).toMatch(new RegExp(`^mcp-copy_menu_month-[0-9a-f]{64}-${sourceDate}$`));
    }
    expect(clones[0]?.idempotencyKey).not.toBe(clones[1]?.idempotencyKey);
  });

  it('reuses the same per-date keys on an identical retry', async () => {
    calendarPayload = novemberCalendar;
    await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    const clones = backendCallsTo('/api/menu/daily/clone');
    expect(clones).toHaveLength(4);
    // Same 10-minute bucket, same arguments: the retry's keys equal the
    // first call's keys per source date.
    expect(clones[2]?.idempotencyKey).toBe(clones[0]?.idempotencyKey);
    expect(clones[3]?.idempotencyKey).toBe(clones[1]?.idempotencyKey);
  });

  it('keeps source-date order across parallel groups', async () => {
    calendarPayload = sixDayCalendar;
    const res = await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    expect(res.status).toBe(200);
    const out = await toolData(res);
    expect(backendCallsTo('/api/menu/daily/clone')).toHaveLength(6);
    expect((out.results as Array<{ sourceDate: string }>).map((r) => r.sourceDate)).toEqual([
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
    ]);
  });

  it('stops before the next parallel group on an auth failure', async () => {
    calendarPayload = sixDayCalendar;
    cloneFailures = { '2026-11-02': 401 };
    await mcpPost('copy_menu_month', { source_month: '2026-11', target_month: '2026-12' });
    // The first group of four still ran; the second group never started.
    expect(backendCallsTo('/api/menu/daily/clone')).toHaveLength(4);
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

  it.each([
    ['anchors as a string', '2026-12-07'],
    ['an anchor without items', [{ date: '2026-12-07' }]],
    ['an anchor with items as a string', [{ date: '2026-12-07', items: 'm1' }]],
    ['an anchor with a null item', [{ date: '2026-12-07', items: [null] }]],
  ])('rejects %s with -32602 and no backend call', async (_label, anchors) => {
    const res = await mcpPost('schedule_menu_pattern', {
      window: 'weekly',
      end_date: '2026-12-31',
      anchors,
    });
    const err = await rpcError(res);
    expect(err.code).toBe(-32602);
    expect(err.message).toMatch(/anchors/);
    expect(backendCallsTo('/menu/daily/pattern')).toHaveLength(0);
  });
});
