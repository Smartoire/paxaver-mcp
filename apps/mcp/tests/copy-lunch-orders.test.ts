/**
 * copy_lunch_orders (#6378): copies a student's past orders to later days as
 * unpaid drafts, names every item it did not copy, and makes no second set
 * of drafts when the call repeats. The stub keeps orders and idempotency keys
 * as the backend does.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { CHILD_TOKEN, FULL_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';

type Json = Record<string, unknown>;

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Json | undefined;
  key: string | null;
}

const WEEK = { source_start: '2026-11-02', source_end: '2026-11-06', target_start: '2026-11-09' };

const calls: Call[] = [];
let orders: Json[] = [];
let calendar: Json = {};
let menus: Record<string, Json[]> = {};
let keys = new Map<string, Json>();
let rejectDraft: Record<string, () => Response> = {};
let pageSize = 200;
/** Draft ids are never used again, also after a discard. */
let draftCount = 0;
/** The read that confirms a draft fails. */
let confirmReadFails = false;
/** Range reads answer with the orders as they were before any draft was made. */
let staleReads = false;
/** Order reads never show drafts, so a written draft cannot be confirmed. */
let hideDrafts = false;
/** Order reads return each order's items in reverse order. */
let reverseItems = false;
let seeded: Json[] = [];

const line = (id: string, unitPriceCents: number, extra: Json = {}) => ({
  menuItemId: id,
  menuItemName: `Item ${id}`,
  quantity: 1,
  unitPriceCents,
  selectedChoices: [],
  selectedToppings: [],
  ...extra,
});
const order = (id: string, menuDate: string, items: Json[], status = 'finalized') => ({ id, menuDate, status, items });
const offer = (id: string, orderableReason: string | null = null) => ({
  id,
  orderable: orderableReason === null,
  orderableReason,
});

/** Put items on the menu of a day, at a price, in both menu reads. */
function serve(day: string, items: Array<Json & { menuItemId: string }>, reason: string | null = null): void {
  (calendar.calendar as Json)[day] = { items: items.map((i) => offer(i.menuItemId, reason)) };
  menus[day] = items.map((i) => ({ priceCents: 500, choiceGroups: [], toppings: [], ...i }));
}

const backend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    const url = new URL(req.url);
    if (url.pathname === '/api/users/me/context') return mockBackend.fetch(req);
    const text = await req.clone().text();
    const body = text ? (JSON.parse(text) as Json) : undefined;
    const key = req.headers.get('Idempotency-Key');
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, body, key });

    if (url.pathname === '/api/lunch/orders') {
      const start = url.searchParams.get('start') ?? '';
      const end = url.searchParams.get('end') ?? '';
      if (confirmReadFails && start === end) return Response.json({ error: 'down' }, { status: 503 });
      const from = Number(url.searchParams.get('cursor') ?? 0);
      // A stale range snapshot still lags; the single-day read that confirms
      // a draft is current, as the backend's reads are.
      const rows = (staleReads && start !== end ? seeded : orders)
        .filter((o) => String(o.menuDate) >= start && String(o.menuDate) <= end)
        .filter((o) => !hideDrafts || o.status !== 'draft')
        .map((o) => (reverseItems && Array.isArray(o.items) ? { ...o, items: [...o.items].reverse() } : o));
      const hasMore = rows.length > from + pageSize;
      return Response.json({
        data: rows.slice(from, from + pageSize),
        pagination: { hasMore, nextCursor: hasMore ? String(from + pageSize) : null },
      });
    }
    if (url.pathname === '/api/schools/test-school/menu/daily/calendar') return Response.json({ data: calendar });
    if (url.pathname === '/api/schools/test-school/menu/daily') {
      return Response.json({ data: { items: menus[url.searchParams.get('date') ?? ''] ?? [] } });
    }
    if (url.pathname === '/api/lunch/orders/draft') {
      const day = String(body?.menuDate);
      const rejection = rejectDraft[day];
      if (rejection) return rejection();
      const replay = keys.get(String(key));
      if (replay) return Response.json({ data: replay }, { status: 201 });
      const items = (body?.items as Json[]).map((i) => ({
        ...i,
        unitPriceCents: menus[day]?.find((m) => m.menuItemId === i.menuItemId)?.priceCents,
      }));
      const itemTotalCents = items.reduce((sum, i) => sum + Number(i.unitPriceCents) * Number((i as Json).quantity), 0);
      const orderId = `draft-${++draftCount}`;
      orders.push(order(orderId, day, items, 'draft'));
      keys.set(String(key), { orderId, itemTotalCents });
      return Response.json({ data: { orderId, itemTotalCents } }, { status: 201 });
    }
    return Response.json({ error: 'unexpected route' }, { status: 500 });
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: backend, PAXAVER_API_US: backend };

async function copy(args: Json = WEEK, token = FULL_TOKEN) {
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
        params: { name: 'copy_lunch_orders', arguments: args },
      }),
    },
    ENV,
  );
  return (await res.json()) as {
    error?: { code: number; message: string };
    result?: { isError?: boolean; structuredContent: Json; _meta?: Json };
  };
}

async function copied(args: Json = WEEK) {
  const json = await copy(args);
  expect(json.error).toBeUndefined();
  expect(json.result?.isError).toBeUndefined();
  return json.result?.structuredContent as {
    created: Json[];
    skipped: Json[];
    failed: Json[];
    priceChanges: Json[] | null;
    totals: Json;
  };
}

const draftCalls = () => calls.filter((c) => c.path === '/api/lunch/orders/draft');

beforeEach(() => {
  calls.length = 0;
  orders = [];
  calendar = { calendar: {}, closedDays: {}, orderingWindow: { minDate: '2026-11-08', maxDate: '2026-12-31' } };
  menus = {};
  keys = new Map();
  rejectDraft = {};
  pageSize = 200;
  draftCount = 0;
  confirmReadFails = false;
  staleReads = false;
  hideDrafts = false;
  reverseItems = false;
});

afterEach(() => vi.useRealTimers());

describe('copy_lunch_orders', () => {
  it('copies each past day to its new day as one draft, with the total', async () => {
    orders = [
      order('o1', '2026-11-02', [line('pizza', 500, { quantity: 2 })]),
      order('o2', '2026-11-02', [line('milk', 150)]),
      order('o3', '2026-11-04', [line('pizza', 500)]),
    ];
    serve('2026-11-09', [{ menuItemId: 'pizza' }, { menuItemId: 'milk', priceCents: 150 }]);
    serve('2026-11-11', [{ menuItemId: 'pizza' }]);

    const out = await copied();
    // The days are written in parallel, so either one can get the first id.
    const draftOn = (day: string) => orders.find((o) => o.status === 'draft' && o.menuDate === day)?.id;
    expect(out.created).toMatchObject([
      { orderId: draftOn('2026-11-09'), sourceDate: '2026-11-02', targetDate: '2026-11-09', itemTotalCents: 1150 },
      { orderId: draftOn('2026-11-11'), sourceDate: '2026-11-04', targetDate: '2026-11-11', itemTotalCents: 500 },
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.priceChanges).toEqual([]);
    expect(out.totals).toEqual({ drafts: 2, itemTotalCents: 1650, skippedItems: 0, failedDays: 0 });
    expect(calls.every((c) => c.method === 'GET' || c.path === '/api/lunch/orders/draft')).toBe(true);
    expect(calls[0]?.query.get('studentId')).toBe('student-1');
  });

  it('sends the past choices and toppings, and no price', async () => {
    const picks = {
      selectedChoices: [{ groupId: 'g1', optionId: 'a', groupName: 'Size', priceAdjustmentCents: 50 }],
      selectedToppings: ['Olives'],
    };
    orders = [order('o1', '2026-11-02', [line('pizza', 600, picks)])];
    serve('2026-11-09', [
      {
        menuItemId: 'pizza',
        choiceGroups: [{ id: 'g1', required: true, multiple: false, options: [{ id: 'a' }, { id: 'b' }] }],
        toppings: [{ name: 'Olives', costCents: 50 }],
      },
    ]);
    await copied();
    expect(draftCalls()[0]?.body).toEqual({
      studentId: 'student-1',
      schoolSlug: 'test-school',
      menuDate: '2026-11-09',
      items: [
        {
          menuItemId: 'pizza',
          menuItemName: 'Item pizza',
          quantity: 1,
          selectedChoices: [{ groupId: 'g1', optionId: 'a' }],
          selectedToppings: ['Olives'],
        },
      ],
    });
  });

  it('copies at the current price and reports the change', async () => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500)])];
    serve('2026-11-09', [{ menuItemId: 'pizza', priceCents: 575 }]);
    const out = await copied();
    expect(out.totals.itemTotalCents).toBe(575);
    expect(out.priceChanges).toEqual([
      {
        orderId: 'draft-1',
        targetDate: '2026-11-09',
        menuItemId: 'pizza',
        menuItemName: 'Item pizza',
        previousUnitPriceCents: 500,
        unitPriceCents: 575,
      },
    ]);
  });

  it('pairs the saved prices with the right items however they are ordered', async () => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500), line('milk', 150)])];
    serve('2026-11-09', [
      { menuItemId: 'pizza', priceCents: 575 },
      { menuItemId: 'milk', priceCents: 150 },
    ]);
    reverseItems = true;
    const out = await copied();
    expect(out.priceChanges).toEqual([
      {
        orderId: 'draft-1',
        targetDate: '2026-11-09',
        menuItemId: 'pizza',
        menuItemName: 'Item pizza',
        previousUnitPriceCents: 500,
        unitPriceCents: 575,
      },
    ]);
  });

  it('copies the other items of a day when one is gone', async () => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500), line('soup', 400)])];
    serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    const out = await copied();
    expect(out.created).toMatchObject([{ items: [{ menuItemId: 'pizza' }] }]);
    expect(out.skipped).toMatchObject([
      { sourceOrderId: 'o1', targetDate: '2026-11-09', menuItemId: 'soup', reason: 'item_gone' },
    ]);
  });

  it.each([
    ['paused', 'ordering_paused'],
    ['deadline_passed', 'cutoff_passed'],
    ['lead_time', 'cutoff_passed'],
    ['sold_out', 'sold_out'],
    ['something_new', 'not_orderable'],
  ])('reports the menu reason %s as %s and makes no draft', async (backendReason, reason) => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500)])];
    serve('2026-11-09', [{ menuItemId: 'pizza' }], backendReason);
    const out = await copied();
    expect(out.skipped).toMatchObject([{ menuItemId: 'pizza', reason }]);
    expect(draftCalls()).toEqual([]);
  });

  it.each([
    ['closed_day', { closedDays: { '2026-11-09': 'Holiday' } }],
    ['cutoff_passed', { orderingWindow: { minDate: '2026-11-10', maxDate: null } }],
    ['beyond_ordering_horizon', { orderingWindow: { minDate: null, maxDate: '2026-11-08' } }],
    ['ordering_paused', { orderingWindow: { orderingPaused: true } }],
  ])('skips a day with reason %s', async (reason, menu) => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500)])];
    serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    Object.assign(calendar, menu);
    const out = await copied();
    expect(out.skipped).toMatchObject([{ targetDate: '2026-11-09', reason }]);
    expect(draftCalls()).toEqual([]);
  });

  const size = (extra: Json = {}) => ({ id: 'g1', multiple: false, options: [{ id: 'a' }, { id: 'b' }], ...extra });
  it.each<[string, Json, Json]>([
    ['a past option is gone', { selectedChoices: [{ groupId: 'g1', optionId: 'z' }] }, { choiceGroups: [size()] }],
    ['a choice is now required', {}, { choiceGroups: [size({ required: true })] }],
    [
      'a group now allows one pick',
      {
        selectedChoices: [
          { groupId: 'g1', optionId: 'a' },
          { groupId: 'g1', optionId: 'b' },
        ],
      },
      { choiceGroups: [size()] },
    ],
    ['a topping is gone', { selectedToppings: ['Olives'] }, { toppings: ['Corn'] }],
  ])('skips an item with choices_changed when %s', async (_, picks, menuItem) => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500, picks)])];
    serve('2026-11-09', [{ menuItemId: 'pizza', ...menuItem }]);
    const out = await copied();
    expect(out.skipped).toMatchObject([{ menuItemId: 'pizza', reason: 'choices_changed' }]);
    expect(draftCalls()).toEqual([]);
  });

  it('copies a website cart order, unless its choices cannot be known', async () => {
    const row = (id: string, menuItemId: string) => ({
      id,
      menuDate: '2026-11-02',
      status: 'confirmed',
      menuItemId,
      menuItemName: `Item ${menuItemId}`,
      quantity: 1,
      unitPriceCents: 500,
    });
    orders = [row('o1', 'pizza'), row('o2', 'wrap')];
    serve('2026-11-09', [{ menuItemId: 'pizza' }, { menuItemId: 'wrap', toppings: ['Corn'] }]);
    const out = await copied();
    expect(out.created).toMatchObject([{ items: [{ sourceOrderId: 'o1', menuItemId: 'pizza' }] }]);
    expect(out.skipped).toMatchObject([{ sourceOrderId: 'o2', reason: 'choices_unknown' }]);
  });

  it('does not copy cancelled or unpaid orders', async () => {
    orders = [
      order('o1', '2026-11-02', [line('pizza', 500)], 'cancelled'),
      order('o2', '2026-11-03', [line('pizza', 500)], 'draft'),
    ];
    serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    serve('2026-11-10', [{ menuItemId: 'pizza' }]);
    const out = await copied();
    expect(out.skipped.map((s) => s.reason)).toEqual(['source_cancelled', 'source_not_paid']);
    expect(draftCalls()).toEqual([]);
  });

  it('reads every page of the past orders', async () => {
    pageSize = 1;
    orders = [
      order('o1', '2026-11-02', [line('pizza', 500)]),
      order('o2', '2026-11-03', [line('pizza', 500)]),
      order('o3', '2026-11-04', [line('pizza', 500)]),
    ];
    for (const day of ['2026-11-09', '2026-11-10', '2026-11-11']) serve(day, [{ menuItemId: 'pizza' }]);
    expect((await copied()).totals.drafts).toBe(3);
  });

  describe('a repeated call', () => {
    beforeEach(() => {
      orders = [order('o1', '2026-11-02', [line('pizza', 500)])];
      seeded = [...orders];
      serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    });

    it('creates nothing later, when the backend forgot the key', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      await copied();
      vi.setSystemTime(Date.now() + 20 * 60_000);
      keys.clear();
      const again = await copied();
      expect(draftCalls()).toHaveLength(1);
      expect(again.created).toEqual([]);
      expect(again.skipped).toMatchObject([{ menuItemId: 'pizza', reason: 'already_ordered' }]);
    });

    it('shares one draft when it runs before the first draft is visible', async () => {
      staleReads = true;
      vi.useFakeTimers({ toFake: ['Date'] });
      const first = await copied();
      // Past the 10-minute window of the ordinary write keys.
      vi.setSystemTime(Date.now() + 20 * 60_000);
      const second = await copied();
      expect(draftCalls()[1]?.key).toBe(draftCalls()[0]?.key);
      expect(draftCalls()[0]?.key).toMatch(/^mcp-copy_lunch_orders-[0-9a-f]{64}$/);
      expect(second.created).toEqual(first.created);
      expect(orders.filter((o) => o.status === 'draft')).toHaveLength(1);
      // The new draft is not in the stale list, so its price is not compared.
      expect(first.priceChanges).toBeNull();
    });

    it('makes a new draft after the user discarded the first', async () => {
      await copied();
      orders = orders.map((o) => (o.status === 'draft' ? { ...o, status: 'cancelled' } : o));
      const again = await copied();
      expect(again.created).toHaveLength(1);
      expect(draftCalls()[1]?.key).not.toBe(draftCalls()[0]?.key);
    });

    // A discard deletes the row; the key keeps its cached answer.
    const discard = () => (orders = orders.filter((o) => o.status !== 'draft'));
    const drafts = () => orders.filter((o) => o.status === 'draft').map((o) => o.id);

    it('writes a real draft after every discard, not only the first', async () => {
      await copied();
      for (const id of ['draft-2', 'draft-3', 'draft-4']) {
        discard();
        const again = await copied();
        expect(again.failed).toEqual([]);
        expect(again.created.map((d) => d.orderId)).toEqual([id]);
        expect(drafts()).toEqual([id]);
      }
    });

    it('shares one draft between two calls after a discard', async () => {
      await copied();
      discard();
      staleReads = true;
      const second = await copied();
      const third = await copied();
      expect(third.created).toEqual(second.created);
      expect(drafts()).toEqual(['draft-2']);
    });

    it('reports the day as failed when no draft can be confirmed', async () => {
      hideDrafts = true;
      const out = await copied();
      expect(out.created).toEqual([]);
      expect(out.failed).toMatchObject([
        { targetDate: '2026-11-09', status: 502, message: expect.stringContaining('not saved') },
      ]);
      expect(draftCalls()).toHaveLength(6);
    });

    it('says the draft may exist when the confirming read fails, and does not write again', async () => {
      confirmReadFails = true;
      const out = await copied();
      expect(out.created).toEqual([]);
      expect(out.failed).toMatchObject([{ status: 502, message: expect.stringContaining('may exist') }]);
      expect(draftCalls()).toHaveLength(1);
      confirmReadFails = false;
      const again = await copied();
      expect(again.skipped).toMatchObject([{ reason: 'already_ordered' }]);
      expect(drafts()).toEqual(['draft-1']);
    });
  });

  it('reports a rejected day with the reason and keeps the other drafts', async () => {
    orders = [
      order('o1', '2026-11-02', [line('pizza', 500)]),
      order('o2', '2026-11-03', [line('pizza', 500)]),
      order('o3', '2026-11-04', [line('pizza', 500)]),
    ];
    for (const day of ['2026-11-09', '2026-11-10', '2026-11-11']) serve(day, [{ menuItemId: 'pizza' }]);
    rejectDraft['2026-11-10'] = () =>
      Response.json({ error: { code: 'VALIDATION_ERROR', message: '0XAB12: School is closed' } }, { status: 422 });
    rejectDraft['2026-11-11'] = () => {
      throw new Error('connection lost: internal-host');
    };
    const out = await copied();
    expect(out.created).toMatchObject([{ targetDate: '2026-11-09' }]);
    expect(out.failed).toMatchObject([
      { targetDate: '2026-11-10', status: 422, message: 'School is closed', items: [{ menuItemId: 'pizza' }] },
      { targetDate: '2026-11-11', status: 502 },
    ]);
    expect(JSON.stringify(out)).not.toContain('internal-host');
  });

  it('asks the client to sign in again when the token is refused', async () => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500)])];
    serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    rejectDraft['2026-11-09'] = () => Response.json({ error: 'expired' }, { status: 401 });
    expect((await copy()).error?.code).toBe(-32001);
  });

  it.each([
    [{ ...WEEK, source_start: '2026-02-30' }, 'source_start must be a date'],
    [{ ...WEEK, source_end: '2026-11-01' }, 'source_end must not be before'],
    [{ ...WEEK, source_start: '2026-10-01' }, 'longer than 31 days'],
    [{ ...WEEK, target_start: '2026-11-06' }, 'target_start must be after source_end'],
    [{ source_start: '2026-11-02' }, 'Missing required parameter(s): source_end, target_start'],
  ])('rejects %j before any backend call', async (args, message) => {
    const json = await copy(args);
    expect(json.error?.code).toBe(-32602);
    expect(json.error?.message).toContain(message);
    expect(calls).toEqual([]);
  });

  it('refuses another family and a child credential', async () => {
    const other = await copy({ ...WEEK, student_id: 'student-9' });
    expect(other.result?.structuredContent.error).toMatchObject({ code: 'FORBIDDEN' });
    const child = await copy(WEEK, CHILD_TOKEN);
    expect(child.result?.structuredContent.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(calls).toEqual([]);
  });

  it('marks the item names as untrusted text', async () => {
    orders = [order('o1', '2026-11-02', [line('pizza', 500, { menuItemName: 'Piz\u200bza' })])];
    serve('2026-11-09', [{ menuItemId: 'pizza' }]);
    const json = await copy();
    expect(json.result?._meta?.['io.paxaver/untrustedFields']).toContain('created[].items[].menuItemName');
    expect(JSON.stringify(json.result?.structuredContent)).toContain('"Pizza"');
  });
});
