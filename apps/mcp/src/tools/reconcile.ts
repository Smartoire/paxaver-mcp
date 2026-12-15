/**
 * 409 reconciliation (#5073). When a write comes back 409, the adapter
 * re-reads the resource with the same user token and correlation id and
 * compares its state with the write's desired end state. It never mutates
 * during reconciliation, and a failed or unreadable re-read is never a
 * success.
 *
 * Only tools listed in RECONCILERS take part. Every other 409 keeps the
 * generic CONFLICT mapping.
 */

import type { Env, AppVariables } from '../env.js';
import { callPaxaverApi, type ApiCallResult } from '../api/client.js';
import { validatePathId } from './shared.js';

type Args = Record<string, unknown>;
type State = Record<string, unknown>;

interface Reconciler {
  /** The read route for the resource the write touched. */
  path: (args: Args) => string;
  /** True when the re-read state already matches the write's desired end state. */
  isDone: (state: State) => boolean;
}

const LUNCH_ORDER_PATH = (args: Args) => `/api/lunch/orders/${validatePathId(args.order_id, 'order_id')}`;

const RECONCILERS: Record<string, Reconciler> = {
  // Repeat cancel: the order is cancelled once cancelledAt is set or the
  // status says so (the order read exposes both, backend GET /orders/:id).
  cancel_my_lunch_order: {
    path: LUNCH_ORDER_PATH,
    isDone: (s) => s.cancelledAt != null || s.status === 'cancelled' || s.status === 'cancelled_by_menu_edit',
  },
  // Pay after an orphaned or unknown outcome: finalized and not cancelled.
  pay_lunch_order_draft: {
    path: LUNCH_ORDER_PATH,
    isDone: (s) => s.status === 'finalized' && s.cancelledAt == null,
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
    read = await callPaxaverApi(env, ctx, { method: 'GET', path: reconciler.path(args), correlationId });
  } catch {
    return { outcome: 'unconfirmed' };
  }
  if (!read.ok) return { outcome: 'unconfirmed' };

  const body = read.data as { data?: unknown } | null;
  const state = (body?.data ?? body) as State | null;
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { outcome: 'unconfirmed' };

  return reconciler.isDone(state) ? { outcome: 'already_done', state } : { outcome: 'conflict', state };
}

/** The compact state the model sees: identifiers and status only, no raw backend body. */
export function compactState(state: State): State {
  const keep = ['id', 'orderId', 'status', 'cancelledAt', 'cancelReason', 'menuDate', 'finalizedAt'] as const;
  const out: State = {};
  for (const key of keep) if (state[key] !== undefined) out[key] = state[key];
  return out;
}
