/**
 * copy_menu_month (#5112): "set up December like November" in one call.
 *
 * Reads the school menu calendar once, maps each source day onto the same
 * weekday in the same week of the target month, and skips closed days and
 * dates past the ordering horizon. Each remaining day is copied with the
 * clone route in small parallel groups; every clone carries an
 * Idempotency-Key derived from the call's key and the source date, so a
 * retry of the tool call does not copy a day twice. Skipped and failed
 * dates are reported per date.
 */

import { callPaxaverApi } from '../api/client.js';
import type { ApiCallResult } from '../api/client.js';
import type { AppVariables, Env } from '../env.js';
import { requireArgs, validatePathId, InvalidParamsError } from './shared.js';

type Args = Record<string, unknown>;

const MONTH_RE = /^(\d{4})-(\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** First and last day of a real YYYY-MM month, or null. */
function monthBounds(month: string): { start: string; end: string } | null {
  const match = MONTH_RE.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const mm = Number(match[2]);
  if (mm < 1 || mm > 12) return null;
  const end = new Date(Date.UTC(year, mm, 0));
  return { start: `${month}-01`, end: end.toISOString().slice(0, 10) };
}

/** ISO weekday of a YYYY-MM-DD date: 1 = Monday ... 7 = Sunday. */
function isoWeekday(date: string): number {
  return ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

/**
 * Map a source date onto the target month: the same ISO weekday in the
 * same week of the month (the Nth Monday of November maps to the Nth
 * Monday of December). Returns null when the target month has no such
 * occurrence (for example a fifth Monday that the target month lacks).
 */
function mapToTargetMonth(sourceDate: string, targetStart: string, targetEnd: string): string | null {
  const weekIndex = Math.ceil(Number(sourceDate.slice(8, 10)) / 7);
  const firstOccurrence = 1 + ((isoWeekday(sourceDate) - isoWeekday(targetStart) + 7) % 7);
  const targetDay = firstOccurrence + (weekIndex - 1) * 7;
  if (targetDay > Number(targetEnd.slice(8, 10))) return null;
  return `${targetStart.slice(0, 7)}-${String(targetDay).padStart(2, '0')}`;
}

interface CalendarPayload {
  calendar?: Record<string, unknown>;
  closedDays?: Record<string, unknown>;
  orderingWindow?: { maxDate?: string | null };
}

/**
 * Copy one month of daily menu onto another. Returns an ApiCallResult:
 * ok with the per-date summary, or the backend error that stopped the
 * copy before any clone call ran.
 */
export async function copyMenuMonth(
  env: Env,
  ctx: AppVariables,
  args: Args,
  correlationId?: string,
  idempotencyKey?: string,
): Promise<ApiCallResult> {
  requireArgs(args, 'source_month', 'target_month');
  const sourceMonth = String(args.source_month);
  const targetMonth = String(args.target_month);
  const source = monthBounds(sourceMonth);
  const target = monthBounds(targetMonth);
  if (!source || !target) {
    throw new InvalidParamsError('source_month and target_month must be real months in YYYY-MM format');
  }
  if (sourceMonth === targetMonth) {
    throw new InvalidParamsError('source_month and target_month must be different months');
  }
  const slug = validatePathId(args.school_slug ?? ctx.schoolSlug, 'school_slug');
  const restaurantId = args.restaurant_id === undefined ? undefined : String(args.restaurant_id);

  // One calendar read covers both months (a span of two months is far
  // below the backend's 400-day cap). It carries the menu days, the
  // closed-day verdicts and the ordering horizon the clone route lacks.
  const rangeStart = source.start < target.start ? source.start : target.start;
  const rangeEnd = source.end > target.end ? source.end : target.end;
  const calendarResult = await callPaxaverApi(env, ctx, {
    method: 'GET',
    path: `/api/schools/${slug}/menu/daily/calendar`,
    query: {
      startDate: rangeStart,
      endDate: rangeEnd,
      restaurantId,
    },
    correlationId,
  });
  if (!calendarResult.ok) return calendarResult;

  const envelope = (calendarResult.data as { data?: CalendarPayload })?.data ?? calendarResult.data;
  const payload = (envelope ?? {}) as CalendarPayload;
  if (!payload.calendar || typeof payload.calendar !== 'object' || Array.isArray(payload.calendar)) {
    throw new InvalidParamsError('The menu calendar could not be read. Try again later.');
  }
  const closedDays = payload.closedDays ?? {};
  const maxDate = typeof payload.orderingWindow?.maxDate === 'string' ? payload.orderingWindow.maxDate : null;

  const results: Array<{ sourceDate: string; targetDate: string; created: number; skipped: number }> = [];
  const skipped: Array<{ sourceDate: string; targetDate: string | null; reason: string }> = [];
  const failed: Array<{ sourceDate: string; targetDate: string; status: number }> = [];
  let totalCreated = 0;
  let totalSkipped = 0;

  const sourceDates = Object.keys(payload.calendar)
    .filter((d) => DATE_RE.test(d) && d >= source.start && d <= source.end)
    .sort();

  interface CloneJob {
    sourceDate: string;
    targetDate: string;
    key?: string;
  }
  const jobs: CloneJob[] = [];

  for (const sourceDate of sourceDates) {
    const targetDate = mapToTargetMonth(sourceDate, target.start, target.end);
    if (!targetDate) {
      skipped.push({ sourceDate, targetDate: null, reason: 'no_matching_date' });
      continue;
    }
    if (closedDays[targetDate]) {
      skipped.push({ sourceDate, targetDate, reason: 'closed_day' });
      continue;
    }
    if (maxDate && targetDate > maxDate) {
      skipped.push({ sourceDate, targetDate, reason: 'beyond_ordering_horizon' });
      continue;
    }
    jobs.push({
      sourceDate,
      targetDate,
      // The call's idempotency key is per tools/call; each clone gets its
      // own key derived from it and the source date, so a retry of the
      // whole call reuses every per-date key.
      key: idempotencyKey ? `${idempotencyKey}-${sourceDate}` : undefined,
    });
  }

  // Clones run in small parallel groups; a month is at most ~31 calls.
  const GROUP_SIZE = 4;
  for (let i = 0; i < jobs.length; i += GROUP_SIZE) {
    const group = jobs.slice(i, i + GROUP_SIZE);
    // The clone route reads the school from the schoolSlug query (it has
    // no school path segment).
    const clones = await Promise.all(
      group.map((job) =>
        callPaxaverApi(env, ctx, {
          method: 'POST',
          path: '/api/menu/daily/clone',
          query: { schoolSlug: slug },
          body: {
            sourceDate: job.sourceDate,
            targetDates: [job.targetDate],
            ...(restaurantId !== undefined ? { restaurantId } : {}),
          },
          idempotencyKey: job.key,
          correlationId,
        }),
      ),
    );
    for (let j = 0; j < group.length; j++) {
      const job = group[j]!;
      const clone = clones[j]!;
      // Auth and missing-school failures repeat on every call — stop
      // before the next group starts.
      if (!clone.ok && (clone.status === 401 || clone.status === 403 || clone.status === 404)) {
        return clone;
      }
      if (!clone.ok) {
        failed.push({ sourceDate: job.sourceDate, targetDate: job.targetDate, status: clone.status });
        continue;
      }
      const cloneData = ((clone.data as { data?: Record<string, unknown> })?.data ?? clone.data) as Record<
        string,
        unknown
      >;
      const created = typeof cloneData.created === 'number' ? cloneData.created : 0;
      const cloneSkipped = typeof cloneData.skipped === 'number' ? cloneData.skipped : 0;
      totalCreated += created;
      totalSkipped += cloneSkipped;
      results.push({ sourceDate: job.sourceDate, targetDate: job.targetDate, created, skipped: cloneSkipped });
    }
  }

  return {
    ok: true,
    status: 200,
    data: {
      schoolSlug: slug,
      sourceMonth,
      targetMonth,
      results,
      skipped,
      failed,
      totals: { created: totalCreated, skipped: totalSkipped, failed: failed.length },
    },
  };
}
