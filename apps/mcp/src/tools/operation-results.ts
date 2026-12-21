/**
 * Confirmed-state reporting for writes (#5099).
 *
 * Every mutating tool result carries `operation: {id?, status, confirmed}`
 * so an agent reports the state the server confirmed instead of inferring
 * success from the request it sent. A write that starts a tracked backend
 * operation (today only the school publish run, #5098) reports the
 * operation id and its live status; a synchronous write reports
 * `completed` with no id.
 *
 * The MCP status vocabulary is the public one: the backend's
 * `operationStatus` (`running`, `succeeded`, `failed`,
 * `awaiting_confirmation`) maps onto `pending`, `completed`, `failed`,
 * `awaiting_confirmation`. An unrecognized backend status is never
 * guessed — the caller turns it into a tool error.
 */

export type OperationStatus = 'pending' | 'completed' | 'failed' | 'awaiting_confirmation';

const OPERATION_STATUS_MAP: Record<string, OperationStatus> = {
  running: 'pending',
  succeeded: 'completed',
  failed: 'failed',
  awaiting_confirmation: 'awaiting_confirmation',
};

/** Map a backend operation status to the public vocabulary; undefined when unknown. */
export function mapOperationStatus(raw: unknown): OperationStatus | undefined {
  return typeof raw === 'string' ? OPERATION_STATUS_MAP[raw] : undefined;
}

export interface OperationField {
  id?: string;
  status: OperationStatus;
  confirmed: boolean;
}

/**
 * Build the `operation` block for a successful write result. `data` is
 * the coerced backend payload (the `data` envelope already unwrapped).
 *
 * - `id` comes from the backend `operationId`/`operation_id` when present.
 * - `status` maps `operationStatus`/`operation_status`; a write with no
 *   operation reports `completed`.
 * - `confirmed` is true only for a final state (completed or failed) —
 *   a pending or awaiting-confirmation outcome is not yet confirmed.
 *
 * Returns `{ ok: false }` on an unrecognized operation status so the
 * dispatcher can fail the call instead of guessing. A non-object payload
 * cannot carry the field and is returned unchanged — the declared
 * outputSchema already requires an object, so that path was already a
 * contract violation upstream.
 */
export function attachOperation(data: unknown): { ok: true; data: unknown } | { ok: false } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: true, data };
  const record = data as Record<string, unknown>;
  const rawStatus = record.operationStatus ?? record.operation_status;
  let status: OperationStatus;
  if (rawStatus === undefined || rawStatus === null) {
    status = 'completed';
  } else {
    const mapped = mapOperationStatus(rawStatus);
    if (!mapped) return { ok: false };
    status = mapped;
  }
  const id = record.operationId ?? record.operation_id;
  const operation: OperationField = {
    ...(typeof id === 'string' && id ? { id } : {}),
    status,
    confirmed: status === 'completed' || status === 'failed',
  };
  return { ok: true, data: { ...record, operation } };
}
