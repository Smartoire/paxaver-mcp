/**
 * 409 reconciliation (#5073). When a write comes back 409, the adapter
 * re-reads the resource with the same user token and correlation id and
 * compares its state with the write's desired end state. It never mutates
 * during reconciliation, and a failed or unreadable re-read is never a
 * success.
 *
 * Only tools listed in RECONCILERS take part. Every other 409 keeps the
 * generic CONFLICT mapping. A resource the re-read cannot show (absent
 * from the read, or the read is not the expected shape) is unconfirmed,
 * never guessed.
 */

import type { Env, AppVariables } from '../env.js';
import { callPaxaverApi, type ApiCallResult } from '../api/client.js';
import { validatePathId } from './shared.js';

type Args = Record<string, unknown>;
type State = Record<string, unknown>;

interface Reconciler {
  /** The read route for the resource the write touched. */
  path: (args: Args) => string;
  /** Query for the read, e.g. the school the write acted on. */
  query?: (args: Args, ctx: AppVariables) => Record<string, string | undefined>;
  /** Pick the resource out of the read payload; null when the read cannot show it. */
  select: (payload: unknown, args: Args) => State | null;
  /** True when the selected state already matches the write's desired end state. */
  isDone: (state: State, args: Args) => boolean;
}

const isObject = (v: unknown): v is State => typeof v === 'object' && v !== null && !Array.isArray(v);
const single = (payload: unknown): State | null => (isObject(payload) ? payload : null);
const findRow =
  (match: (row: State, args: Args) => boolean) =>
  (payload: unknown, args: Args): State | null => {
    if (!Array.isArray(payload)) return null;
    const row = payload.find((r): r is State => isObject(r) && match(r, args));
    return row ?? null;
  };
const schoolOf = (args: Args, ctx: AppVariables) => (args.school_slug as string | undefined) ?? ctx.schoolSlug;

const LUNCH_ORDER_PATH = (args: Args) => `/api/lunch/orders/${validatePathId(args.order_id, 'order_id')}`;
const LUNCH_ORDER = { path: LUNCH_ORDER_PATH, select: single };

const RECONCILERS: Record<string, Reconciler> = {
  // Repeat cancel: the order is cancelled once cancelledAt is set or the
  // status says so (the order read exposes both, backend GET /orders/:id).
  cancel_my_lunch_order: {
    ...LUNCH_ORDER,
    isDone: (s) => s.cancelledAt != null || s.status === 'cancelled' || s.status === 'cancelled_by_menu_edit',
  },
  // Pay after an orphaned or unknown outcome: finalized and not cancelled.
  pay_lunch_order_draft: {
    ...LUNCH_ORDER,
    isDone: (s) => s.status === 'finalized' && s.cancelledAt == null,
  },
  // A registration exists for this student and program in an active state.
  register_for_program: {
    path: () => '/api/programs/registrations',
    query: (args, ctx) => ({ schoolSlug: schoolOf(args, ctx), programId: String(args.program_id) }),
    select: findRow((r, args) => r.programId === String(args.program_id) && r.studentId === String(args.student_id)),
    isDone: (s) => s.status === 'registered' || s.status === 'waitlist',
  },
  // The program registration is cancelled (backend list shows all statuses).
  cancel_program_registration: {
    path: () => '/api/programs/registrations',
    query: (args, ctx) => ({ schoolSlug: schoolOf(args, ctx) }),
    select: findRow((r, args) => r.id === String(args.registration_id)),
    isDone: (s) => s.status === 'cancelled',
  },
  // The caller's ticket for this event exists. The list shows only
  // non-cancelled tickets, so a row is an active registration.
  register_for_event: {
    path: () => '/api/events/tickets/mine',
    select: findRow((r, args) => r.eventId === String(args.event_id)),
    isDone: (s) => s.status !== 'cancelled',
  },
  // A 409 on rsvp_club_fixture is a CLASH (the member already has a
  // conflicting commitment) — the write did not land. Re-reading the
  // fixture still shows whether the RSVP actually recorded (a retry
  // after an unknown outcome), so 'already_done' is reachable; a clash
  // reads back as 'conflict'.
  rsvp_club_fixture: {
    path: (args) =>
      `/api/orgs/${validatePathId(args.org_slug, 'org_slug')}/fixtures/${validatePathId(args.fixture_id, 'fixture_id')}`,
    select: (payload, args) => {
      const rsvps = (payload as { rsvps?: unknown[] } | null)?.rsvps;
      if (!Array.isArray(rsvps)) return null;
      const row = rsvps.find((r): r is State => isObject(r) && r.memberId === String(args.member_id));
      return row ?? null;
    },
    isDone: (s, args) => s.status === args.status,
  },
};

export type Reconciliation =
  { outcome: 'already_done'; state: State } | { outcome: 'conflict'; state: State } | { outcome: 'unconfirmed' };

interface Deps {
  env: Env;
  ctx: AppVariables;
  correlationId?: string;
}

/** Reconcile a 409 for a registered tool, or return null when the tool is not registered. */
export async function reconcileConflict(
  name: string,
  args: Args,
  { env, ctx, correlationId }: Deps,
): Promise<Reconciliation | null> {
  const reconciler = RECONCILERS[name];
  if (!reconciler) return null;

  let read: ApiCallResult;
  try {
    read = await callPaxaverApi(env, ctx, {
      method: 'GET',
      path: reconciler.path(args),
      query: reconciler.query?.(args, ctx),
      correlationId,
    });
  } catch {
    return { outcome: 'unconfirmed' };
  }
  if (!read.ok) return { outcome: 'unconfirmed' };

  const body = read.data as { data?: unknown } | null;
  const state = reconciler.select(body?.data ?? body, args);
  if (!state) return { outcome: 'unconfirmed' };

  return reconciler.isDone(state, args) ? { outcome: 'already_done', state } : { outcome: 'conflict', state };
}

/** The compact state the model sees: identifiers and status only, no raw backend body. */
export function compactState(state: State): State {
  const keep = [
    'id',
    'orderId',
    'eventId',
    'programId',
    'studentId',
    'status',
    'cancelledAt',
    'cancelReason',
    'menuDate',
    'finalizedAt',
    'memberId',
    'fixtureId',
  ] as const;
  const out: State = {};
  for (const key of keep) if (state[key] !== undefined) out[key] = state[key];
  return out;
}
