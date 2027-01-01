/**
 * copy_lunch_orders (#6378): "repeat last week's lunches" in one call.
 *
 * Reads the student's past orders, moves each order date by the same number
 * of days, and creates one unpaid draft per open target day. The menu
 * calendar says why an item cannot be ordered on a day; the draft route
 * prices every item from the current menu. Nothing is paid here.
 *
 * The order list is the source, not /orders/by-range: only the list carries
 * the unit prices, the toppings and the orders placed from the website cart.
 *
 * A repeated call creates no second set of drafts: an item that the student
 * already has on the target day is skipped. The Idempotency-Key covers the
 * target day's orders, so two calls at the same time share one draft. The
 * backend answers a known key with its cached response, which can name a
 * draft the user already discarded, so every draft is read back before it
 * is reported; a missing one is written once more under a new key.
 */

import { callPaxaverApi } from '../api/client.js';
import type { ApiCallResult } from '../api/client.js';
import type { AppVariables, Env } from '../env.js';
import { backendToolError } from '../lib/errors.js';
import { InvalidParamsError, addDays, isoDay, lunchOrderTarget, requireArgs, validatePathId } from './shared.js';

type Args = Record<string, unknown>;

/** One month of lunches: one menu read and one draft per target day. */
const MAX_RANGE_DAYS = 31;
const GROUP_SIZE = 4;

interface OrderItem {
  menuItemId: string;
  menuItemName: string | null;
  quantity: number;
  unitPriceCents: number | null;
  selectedChoices: Array<{ groupId: string; optionId: string }>;
  selectedToppings: string[];
}

interface OrderRow extends OrderItem {
  id: string;
  menuDate: string;
  status: string;
  /** Absent on website cart orders: the row is the single item, without its picks. */
  items?: OrderItem[];
}

interface CalendarPayload {
  calendar?: Record<string, { items: Array<{ id: string; orderable: boolean; orderableReason: string | null }> }>;
  closedDays?: Record<string, unknown>;
  orderingWindow?: { minDate?: string | null; maxDate?: string | null; orderingPaused?: boolean };
}

interface MenuItem {
  menuItemId: string;
  choiceGroups?: Array<{ id: string; required?: boolean; multiple?: boolean; options?: Array<{ id: string }> }>;
  toppings?: Array<string | { name: string }>;
}

interface Line {
  sourceOrderId: string;
  sourceDate: string;
  targetDate: string;
  item: OrderItem;
  picksKnown: boolean;
}

const ITEM_REASONS: Record<string, string> = {
  paused: 'ordering_paused',
  deadline_passed: 'cutoff_passed',
  lead_time: 'cutoff_passed',
  ordering_closed: 'cutoff_passed',
  sold_out: 'sold_out',
};

function payloadOf(result: ApiCallResult): unknown {
  return (result.data as { data?: unknown } | null)?.data ?? result.data;
}

/** Every order of the student in the range, or the failed backend call. */
async function readOrders(
  read: (path: string, query: Record<string, string | undefined>) => Promise<ApiCallResult>,
  studentId: string,
  start: string,
  end: string,
): Promise<{ orders: OrderRow[] } | { error: ApiCallResult }> {
  const orders: OrderRow[] = [];
  let cursor: string | undefined;
  do {
    const result = await read('/api/lunch/orders', { studentId, start, end, perPage: '200', cursor });
    if (!result.ok) return { error: result };
    const rows = payloadOf(result);
    if (!Array.isArray(rows)) return { error: { ok: false, status: 502, data: null } };
    orders.push(...(rows as OrderRow[]));
    const page = (result.data as { pagination?: { hasMore?: boolean; nextCursor?: string | null } }).pagination;
    cursor = page?.hasMore ? (page.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return { orders };
}

/** Why the day is not open for the item, or null when it can be ordered. */
function dayBlockReason(line: Line, menu: CalendarPayload): string | null {
  const { targetDate, item } = line;
  const { minDate, maxDate, orderingPaused } = menu.orderingWindow ?? {};
  if (menu.closedDays?.[targetDate]) return 'closed_day';
  if (orderingPaused) return 'ordering_paused';
  if (minDate && targetDate < minDate) return 'cutoff_passed';
  if (maxDate && targetDate > maxDate) return 'beyond_ordering_horizon';
  const offers = menu.calendar?.[targetDate]?.items.filter((i) => i.id === item.menuItemId) ?? [];
  if (offers.length === 0) return 'item_gone';
  if (offers.some((i) => i.orderable)) return null;
  return ITEM_REASONS[offers[0]?.orderableReason ?? ''] ?? 'not_orderable';
}

/** Why the past picks do not fit the item's current options, or null. */
function picksBlockReason(line: Line, menuItem: MenuItem | undefined): string | null {
  if (!menuItem) return 'item_gone';
  const groups = menuItem.choiceGroups ?? [];
  const toppings = (menuItem.toppings ?? []).map((t) => (typeof t === 'string' ? t : t.name));
  if (!line.picksKnown) return groups.length || toppings.length ? 'choices_unknown' : null;
  const { selectedChoices, selectedToppings } = line.item;
  const fits =
    selectedToppings.every((name) => toppings.includes(name)) &&
    selectedChoices.every((c) =>
      groups.some((g) => g.id === c.groupId && g.options?.some((o) => o.id === c.optionId)),
    ) &&
    groups.every((g) => {
      const picks = selectedChoices.filter((c) => c.groupId === g.id).length;
      return (picks > 0 || !g.required) && (picks <= 1 || g.multiple);
    });
  return fits ? null : 'choices_changed';
}

async function draftKey(parts: unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `mcp-copy_lunch_orders-${hex}`;
}

/**
 * Copy a range of past orders onto later days as unpaid drafts. Returns ok
 * with the drafts, the total and every item that was not copied, or the
 * backend error that stopped the copy before the first draft.
 */
export async function copyLunchOrders(
  env: Env,
  ctx: AppVariables,
  args: Args,
  correlationId?: string,
): Promise<ApiCallResult> {
  requireArgs(args, 'source_start', 'source_end', 'target_start');
  const sourceStart = isoDay(args.source_start, 'source_start');
  const sourceEnd = isoDay(args.source_end, 'source_end');
  const targetStart = isoDay(args.target_start, 'target_start');
  if (sourceEnd < sourceStart) throw new InvalidParamsError('source_end must not be before source_start');
  if (sourceEnd >= addDays(sourceStart, MAX_RANGE_DAYS)) {
    throw new InvalidParamsError(`The source range cannot be longer than ${MAX_RANGE_DAYS} days`);
  }
  if (targetStart <= sourceEnd) throw new InvalidParamsError('target_start must be after source_end');
  const offsetDays = (Date.parse(targetStart) - Date.parse(sourceStart)) / 86_400_000;
  const targetEnd = addDays(sourceEnd, offsetDays);

  const target = lunchOrderTarget(args, ctx);
  if (target.studentId === undefined) {
    throw new InvalidParamsError('student_id is required when the user has more than one student');
  }
  const studentId = String(target.studentId);
  const slug = validatePathId(target.schoolSlug, 'school_slug');

  const read = (path: string, query: Record<string, string | undefined>) =>
    callPaxaverApi(env, ctx, { method: 'GET', path, query, correlationId });

  const source = await readOrders(read, studentId, sourceStart, sourceEnd);
  if ('error' in source) return source.error;
  const existing = await readOrders(read, studentId, targetStart, targetEnd);
  if ('error' in existing) return existing.error;
  const calendarResult = await read(`/api/schools/${slug}/menu/daily/calendar`, {
    startDate: targetStart,
    endDate: targetEnd,
  });
  if (!calendarResult.ok) return calendarResult;
  const menu = (payloadOf(calendarResult) ?? {}) as CalendarPayload;
  if (!menu.calendar) return { ok: false, status: 502, data: null };

  const ordersOn = (day: string) => existing.orders.filter((o) => o.menuDate === day);
  const isCancelled = (o: OrderRow) => o.status.startsWith('cancelled');

  const skipped: Array<Record<string, unknown>> = [];
  const skip = ({ item, sourceOrderId, sourceDate, targetDate }: Line, reason: string) =>
    skipped.push({
      sourceOrderId,
      sourceDate,
      targetDate,
      menuItemId: item.menuItemId,
      menuItemName: item.menuItemName,
      reason,
    });

  const byDay = new Map<string, Line[]>();
  for (const order of source.orders.sort((a, b) => (`${a.menuDate}${a.id}` < `${b.menuDate}${b.id}` ? -1 : 1))) {
    for (const item of order.items ?? [order]) {
      const line: Line = {
        sourceOrderId: order.id,
        sourceDate: order.menuDate,
        targetDate: addDays(order.menuDate, offsetDays),
        item,
        picksKnown: order.items !== undefined,
      };
      const alreadyThere = ordersOn(line.targetDate).some(
        (o) => !isCancelled(o) && (o.items ?? [o]).some((i) => i.menuItemId === item.menuItemId),
      );
      const reason = isCancelled(order)
        ? 'source_cancelled'
        : order.status === 'draft' || order.status === 'pending'
          ? 'source_not_paid'
          : alreadyThere
            ? 'already_ordered'
            : dayBlockReason(line, menu);
      if (reason) skip(line, reason);
      else byDay.set(line.targetDate, [...(byDay.get(line.targetDate) ?? []), line]);
    }
  }

  const created: Array<{ orderId: string; itemTotalCents: number; lines: Line[] }> = [];
  const failed: Array<Record<string, unknown>> = [];
  let unauthorized: ApiCallResult | undefined;

  async function copyDay(targetDate: string, candidates: Line[]): Promise<void> {
    let lines = candidates;
    const fail = (result: ApiCallResult) => {
      if (result.status === 401) unauthorized = result;
      const { message } = backendToolError(result.status, result.data, { trustBackendMessage: true });
      failed.push({
        targetDate,
        items: lines.map(({ item, sourceOrderId }) => ({
          sourceOrderId,
          menuItemId: item.menuItemId,
          menuItemName: item.menuItemName,
        })),
        status: result.status,
        message,
      });
    };
    // A dropped connection on one day must not hide the drafts of the others.
    const unreachable = (): ApiCallResult => ({ ok: false, status: 502, data: null });

    const day = await read(`/api/schools/${slug}/menu/daily`, { date: targetDate }).catch(unreachable);
    if (!day.ok) return fail(day);
    const menuItems = (payloadOf(day) as { items?: MenuItem[] } | null)?.items ?? [];
    lines = lines.filter((line) => {
      const reason = picksBlockReason(
        line,
        menuItems.find((m) => m.menuItemId === line.item.menuItemId),
      );
      if (reason) skip(line, reason);
      return !reason;
    });
    if (lines.length === 0) return;

    const body = {
      studentId,
      schoolSlug: slug,
      menuDate: targetDate,
      items: lines.map(({ item }) => ({
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName ?? undefined,
        quantity: item.quantity,
        selectedChoices: item.selectedChoices?.map(({ groupId, optionId }) => ({ groupId, optionId })),
        selectedToppings: item.selectedToppings?.length ? item.selectedToppings : undefined,
      })),
    };
    const dayState = ordersOn(targetDate).map((o) => [o.id, o.status]);
    const keyParts = [ctx.userId, body, dayState, args.request_id ?? null];
    const writeDraft = async (parts: unknown[]) =>
      callPaxaverApi(env, ctx, {
        method: 'POST',
        path: '/api/lunch/orders/draft',
        body,
        idempotencyKey: await draftKey(parts),
        correlationId,
      }).catch(unreachable);
    const draftPayload = (result: ApiCallResult) =>
      payloadOf(result) as { orderId?: unknown; itemTotalCents?: unknown } | null;

    // A cached answer can name a draft that a discard already deleted, so
    // the day is read back before the draft is reported.
    const confirmDraft = async (orderId: string): Promise<'present' | 'absent' | 'unknown'> => {
      const dayOrders = await readOrders(read, studentId, targetDate, targetDate).catch(() => null);
      if (!dayOrders || 'error' in dayOrders) return 'unknown';
      return dayOrders.orders.some((o) => o.id === orderId && !isCancelled(o)) ? 'present' : 'absent';
    };
    const unconfirmed = () => {
      failed.push({
        targetDate,
        items: lines.map(({ item, sourceOrderId }) => ({
          sourceOrderId,
          menuItemId: item.menuItemId,
          menuItemName: item.menuItemName,
        })),
        status: 502,
        message: 'The draft could not be confirmed',
      });
    };

    let draft = await writeDraft(keyParts);
    if (!draft.ok) return fail(draft);
    let { orderId, itemTotalCents } = draftPayload(draft) ?? {};
    if (typeof orderId !== 'string' || typeof itemTotalCents !== 'number') return fail(unreachable());
    let state = await confirmDraft(orderId);
    if (state === 'absent') {
      // The cached answer belonged to a discarded draft: write once more
      // under a key the cache does not hold.
      draft = await writeDraft([...keyParts, 'retry', orderId]);
      if (!draft.ok) return fail(draft);
      ({ orderId, itemTotalCents } = draftPayload(draft) ?? {});
      if (typeof orderId !== 'string' || typeof itemTotalCents !== 'number') return fail(unreachable());
      state = await confirmDraft(orderId);
    }
    if (state !== 'present') return unconfirmed();
    created.push({ orderId, itemTotalCents, lines });
  }

  const days = [...byDay];
  for (let i = 0; i < days.length && !unauthorized; i += GROUP_SIZE) {
    await Promise.all(days.slice(i, i + GROUP_SIZE).map(([day, lines]) => copyDay(day, lines)));
  }
  if (unauthorized && created.length === 0) return unauthorized;

  // The saved drafts carry the prices the backend set. null: not compared.
  let priceChanges: Array<Record<string, unknown>> | null = [];
  if (created.length > 0) {
    const saved = await readOrders(read, studentId, targetStart, targetEnd).catch(() => null);
    const rows = saved && 'orders' in saved ? saved.orders : [];
    for (const { orderId, lines } of created) {
      const savedItems = rows.find((o) => o.id === orderId)?.items;
      if (savedItems?.length !== lines.length) {
        priceChanges = null;
        break;
      }
      const pool = [...savedItems];
      let unpaired = false;
      for (const { item, targetDate } of lines) {
        const at = pool.findIndex((i) => i.menuItemId === item.menuItemId && i.quantity === item.quantity);
        if (at < 0) {
          unpaired = true;
          break;
        }
        const now = pool.splice(at, 1)[0]?.unitPriceCents;
        const before = item.unitPriceCents;
        if (typeof before === 'number' && typeof now === 'number' && before !== now) {
          priceChanges?.push({
            orderId,
            targetDate,
            menuItemId: item.menuItemId,
            menuItemName: item.menuItemName,
            previousUnitPriceCents: before,
            unitPriceCents: now,
          });
        }
      }
      if (unpaired) {
        priceChanges = null;
        break;
      }
    }
  }

  const byTargetDate = (a: { targetDate?: unknown }, b: { targetDate?: unknown }) =>
    String(a.targetDate).localeCompare(String(b.targetDate));
  return {
    ok: true,
    status: 200,
    data: {
      studentId,
      schoolSlug: slug,
      created: created
        .map(({ orderId, itemTotalCents, lines }) => ({
          orderId,
          sourceDate: lines[0]?.sourceDate,
          targetDate: lines[0]?.targetDate,
          itemTotalCents,
          items: lines.map(({ item, sourceOrderId }) => ({
            sourceOrderId,
            menuItemId: item.menuItemId,
            menuItemName: item.menuItemName,
            quantity: item.quantity,
          })),
        }))
        .sort(byTargetDate),
      skipped: skipped.sort(byTargetDate),
      failed: failed.sort(byTargetDate),
      priceChanges,
      totals: {
        drafts: created.length,
        itemTotalCents: created.reduce((sum, d) => sum + d.itemTotalCents, 0),
        skippedItems: skipped.length,
        failedDays: failed.length,
      },
    },
  };
}
