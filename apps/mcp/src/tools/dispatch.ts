/**
 * Tool dispatcher. Routes each MCP tool call to the corresponding backend
 * API endpoint via the service-binding client. The MCP server contains NO
 * business logic — it is a thin adapter.
 *
 * Idempotency: mutating tools receive an idempotency key derived from the
 * user, the tool name and the canonical arguments inside a 10-minute
 * bucket, an explicit `request_id`, or a verified paid-confirmation state
 * (see makeIdempotencyKey). The backend
 * is expected to honor the Idempotency-Key header for duplicate suppression.
 *
 * The tool → backend route mapping lives in `tools.ts` as a declarative
 * spec table (`TOOL_SPECS`). This module is the orchestrator: it resolves
 * the tool policy, derives the idempotency key, performs the shared
 * ownership validation, delegates to the spec-driven handler, and shapes
 * the final MCP response.
 */

import type { AppVariables, Env } from '../env.js';
import {
  mcpError,
  apiErrorToMcp,
  backendToolError,
  toolErrorResult,
  toolRefusal,
  type PublicToolError,
} from '../lib/errors.js';
import { getToolPolicy } from '../lib/policies.js';
import { regionBaseUrl } from '../lib/regions.js';
import { ALL_TOOLS } from '../schemas.js';
import { callPaxaverApi } from '../api/client.js';
import type { ApiCallResult } from '../api/client.js';
import type { DispatchContext, RpcId } from './shared.js';
import { InvalidParamsError, ToolRefusedError, validatePathId } from './shared.js';
import { coerceOutput } from './coerce.js';
import { attachOperation } from './operation-results.js';
import { cleanUntrusted } from '../lib/untrusted.js';
import { handleTool, requiredArgsFor, REGION_CURRENCY } from './tools.js';
import { compactState, reconcileConflict, type Reconciliation } from './reconcile.js';
import {
  applyElicitedArgs,
  backendConfirmationInputRequired,
  buildBackendConfirmation,
  buildInputRequired,
  confirmPaidRegistration,
  missingRequiredArgs,
  parseBackendConfirmation,
  pendingBackendConfirmation,
} from './elicitation.js';
import type { ElicitationContext, PaidGateOutcome, PendingBackendConfirmation } from './elicitation.js';

export function toolResult(id: RpcId, name: string, data: unknown): Response {
  // Free-text fields another user wrote get invisible/bidi characters
  // stripped and are named under _meta so the client knows to treat
  // them as data, not instructions (#5379).
  const { data: cleaned, paths } = cleanUntrusted(name, data);
  const result: Record<string, unknown> = {
    resultType: 'complete',
    content: [{ type: 'text', text: JSON.stringify(cleaned) }],
    structuredContent: cleaned as Record<string, unknown>,
  };
  if (paths.length > 0) {
    result._meta = { 'io.paxaver/untrustedFields': paths };
  }
  return Response.json({ jsonrpc: '2.0', id, result });
}

function toolError(id: RpcId, code: number, message: string): Response {
  return Response.json(mcpError(id, code, message));
}

/** A failed tool call reported as a tool result (`isError: true`), not a protocol error. */
export function toolFailure(id: RpcId, error: PublicToolError): Response {
  return Response.json(toolErrorResult(id, error));
}

/**
 * A 409 after reconciliation (#5073). `already_done` is a success with the
 * confirmed current state; `conflict` is an error that carries the state;
 * an unreadable state is the original conflict, never a success.
 */
function reconciledResponse(id: RpcId, name: string, args: Record<string, unknown>, r: Reconciliation): Response {
  if (r.outcome === 'already_done') {
    const data: Record<string, unknown> = {
      outcome: 'already_done',
      ...(args.order_id !== undefined ? { orderId: String(args.order_id) } : {}),
      state: compactState(r.state),
    };
    // The confirmed current state is a completed write — report it like
    // any other mutating result (#5099). No operationStatus can appear
    // here, so the attach cannot fail.
    if (name !== 'sign_out' && getToolPolicy(name)?.mutates) {
      const attached = attachOperation(data);
      if (attached.ok) return toolResult(id, name, attached.data);
    }
    return toolResult(id, name, data);
  }
  if (r.outcome === 'conflict') {
    return Response.json(
      toolErrorResult(id, toolRefusal('CONFLICT', 'This action conflicts with the current state of the order.'), {
        outcome: 'conflict',
        state: compactState(r.state),
      }),
    );
  }
  return toolFailure(
    id,
    toolRefusal(
      'CONFLICT',
      'This action conflicts with the current state, and the current state could not be confirmed. Check the order before trying again.',
    ),
  );
}

/**
 * A failed backend call (#5073). 401 stays a protocol error: the client
 * must re-authenticate. Every other status is a tool execution error, a
 * normal result with `isError: true`, so the model sees the outcome.
 */
function backendFailure(id: RpcId, result: ApiCallResult | undefined, trustBackendMessage = false): Response {
  const status = result?.status ?? 500;
  if (status === 401) {
    const err = apiErrorToMcp(401);
    return toolError(id, err.code, err.message);
  }
  return toolFailure(id, backendToolError(status, result?.data, { trustBackendMessage }));
}

// Wallet-charging tools surface the regional top-up page on insufficient
// funds. The URL is a static destination per region — never a checkout
// session or card-payment link.
function walletTopUpMessage(env: Env, ctx: AppVariables): string {
  const url = new URL('/wallet/top-up', regionBaseUrl(env, ctx.country)).toString();
  return `Insufficient wallet balance. Top up at ${url}, then retry this tool.`;
}

// Donations report the shortage as a 409 conflict; the other wallet
// tools as a 422.
const WALLET_CHARGE_TOOLS = new Set([
  'pay_lunch_order_draft',
  'change_lunch_order',
  'register_for_event',
  'register_for_program',
  'donate_to_campaign',
]);

// Draft create/update and the event-contribution writes surface the
// backend's validation message: a missing required choice group names the
// group to pick, a closed day names the date, a full contribution item says
// so — the model can fix the call and retry instead of reporting a bare
// error. Every 422 these routes raise is an AppError.validation message
// written for end users.
const VALIDATION_MESSAGE_TOOLS = new Set([
  'draft_announcement',
  'create_lunch_order_draft',
  'update_lunch_order_draft',
  'change_lunch_order',
  'pledge_event_contribution',
  'cancel_my_contribution',
  'create_event_contribution_item',
  'update_event_contribution_item',
  'create_event_contribution_booth',
  'update_event_contribution_booth',
  'create_campaign',
  'update_campaign',
  // Club writes (#5538): the backend zod failures are AppError.validation
  // messages written for end users.
  'create_club_season',
  'update_club_season',
  'create_club_team',
  'update_club_team',
  'set_club_team_staff',
  'set_club_team_roster',
  'create_club_fixture',
  'update_club_fixture',
  'rsvp_club_fixture',
]);

/**
 * The backend's structured error object ({success:false, error:{code,
 * message, details}}), tolerant of the plain-string error shape older
 * routes still send.
 */
function backendError(data: unknown): { code?: string; message?: string; details?: unknown } | null {
  const err = (data as { error?: unknown } | null | undefined)?.error;
  if (typeof err === 'string') return { message: err };
  if (err && typeof err === 'object') return err as { code?: string; message?: string; details?: unknown };
  return null;
}

/**
 * ASSISTANT_PAYMENTS_DISABLED (#3679): the account turned "assistants may
 * pay from my wallet" off. Relay the backend's user-safe message and name
 * the draft/order the user can finish in the Paxaver app — never the
 * generic 403 text, which would hide the way forward.
 */
function assistantConsentMessage(result: ApiCallResult, name: string, args: Record<string, unknown>): string | null {
  if (result.status !== 403) return null;
  const err = backendError(result.data);
  if (err?.code !== 'ASSISTANT_PAYMENTS_DISABLED') return null;
  const base =
    typeof err.message === 'string' && err.message.trim()
      ? err.message
          .replace(/^0X[0-9A-Fa-f]+:\s*/, '')
          .trim()
          .slice(0, 500)
      : 'Assistant payments are turned off for this account.';
  const details = err.details && typeof err.details === 'object' ? (err.details as Record<string, unknown>) : {};
  const draftId =
    (typeof details.orderId === 'string' && details.orderId) ||
    (typeof details.draftId === 'string' && details.draftId) ||
    ((name === 'pay_lunch_order_draft' || name === 'change_lunch_order') && typeof args.order_id === 'string'
      ? args.order_id
      : '') ||
    '';
  const eventId = typeof details.eventId === 'string' ? details.eventId : '';
  const ref = draftId
    ? name === 'change_lunch_order'
      ? ` Order ${draftId} can be changed in the Paxaver app.`
      : ` Draft order ${draftId} stays saved — the user can pay it in the Paxaver app.`
    : eventId
      ? ` Event ${eventId} can be registered in the Paxaver app.`
      : '';
  return `${base}${ref}`;
}

// change_lunch_order refusals name their reason in the backend error code;
// relay a clear message instead of the generic conflict text. The PAYMENT_*
// codes mean a card checkout started before the wallet-only contract — the
// user finishes or cancels it in the Paxaver app; the link never crosses MCP.
const CHANGE_ORDER_CONFLICTS: Record<string, string> = {
  ORDER_FROZEN: 'Orders for that menu date are past the ordering deadline and can no longer be changed.',
  LABELS_SENT: 'Order labels have already been sent, so this order can no longer be changed.',
  ORDER_NOT_FINALIZED: 'Only a finalized order can be changed; use update_lunch_order_draft for a draft.',
  ORDER_CANCELLING: 'This order is being changed or cancelled right now. Reload it and try again.',
  ORDER_CONFLICT: 'This order is being changed or cancelled right now. Reload it and try again.',
  ORDER_PENDING: 'The order change is still being recorded. Try again in a moment.',
  PAYMENT_IN_PROGRESS:
    'A payment for this order change is still in progress. Finish or cancel it in the Paxaver app, then try again.',
  PAYMENT_VERIFY_FAILED:
    'The payment for this order change could not be verified. Finish or cancel it in the Paxaver app, then try again.',
};

// JSON with sorted object keys, so equal arguments give equal text.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Width of the window in which an identical write shares one key. */
export const IDEMPOTENCY_BUCKET_MS = 10 * 60 * 1000;

/**
 * Idempotency key: `mcp-<tool>-<sha256 hex>`. It depends on what the
 * operation is, not on how the request arrived: the JSON-RPC id, session and
 * correlation id stay out of the hash, so a model retry gets the same key.
 * A non-empty string `request_id` argument names the operation explicitly and replaces
 * the bucket and arguments. Otherwise the key covers the user, the tool, the
 * canonical arguments and a 10-minute time bucket, so an identical call in
 * the same bucket is one operation and a later one is new. A verified paid
 * state (#5876) replaces both: it is the signed identity of the confirmed
 * charge, so every replay of the same accepted state is one operation no
 * matter where the bucket boundary falls. The key is ASCII only, so it is
 * always a valid header value.
 */
export async function makeIdempotencyKey(
  toolName: string,
  args: Record<string, unknown>,
  ctx: Pick<AppVariables, 'userId'>,
  now: number = Date.now(),
  verifiedState?: string,
): Promise<string> {
  const requestId = args.request_id;
  // An empty string names no operation: it must not turn every write of
  // this tool into one shared key.
  const scope = verifiedState
    ? ['state', verifiedState]
    : typeof requestId === 'string' && requestId.length > 0
      ? ['request', requestId]
      : ['bucket', Math.floor(now / IDEMPOTENCY_BUCKET_MS), canonicalJson(args)];
  const material = JSON.stringify([ctx.userId, toolName, ...scope]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `mcp-${toolName}-${hex}`;
}

/**
 * Validate that user-supplied student_id and school_slug arguments are
 * owned by the authenticated user. Prevents cross-tenant access when the
 * MCP client sends an ID that does not belong to the user context.
 *
 * Platform admins are exempt — they may act on any school.
 */
function validateOwnership(args: Record<string, unknown>, ctx: AppVariables, roleGated: boolean): void {
  // Non-admin callers must supply a student_id from their context.
  if (args.student_id !== undefined && !ctx.isPlatformAdmin && !ctx.studentIds?.includes(String(args.student_id))) {
    throw new ToolRefusedError('FORBIDDEN', 'student_id is not permitted for this user');
  }
  // school_slug: if the caller supplies one, it must be a school the user
  // belongs to. If we don't know the user's schools and they aren't a
  // platform admin, we can't validate it — reject rather than forward
  // blindly. Platform admins can act on any school. Child credentials
  // stay on the active school only. A role-gated tool already proved the
  // caller's role at that school (#4128), so the active-school list is
  // not consulted for it.
  if (args.school_slug !== undefined && !ctx.isPlatformAdmin) {
    const slug = String(args.school_slug);
    const schools = (
      ctx.assistantMode === 'child' ? [ctx.schoolSlug] : [ctx.schoolSlug, ...(ctx.schoolSlugs ?? [])]
    ).filter(Boolean);
    if (!roleGated && schools.length === 0) {
      throw new ToolRefusedError('FORBIDDEN', 'school_slug cannot be verified for this user');
    }
    if (!roleGated && !schools.includes(slug)) {
      throw new ToolRefusedError('FORBIDDEN', 'school_slug does not match the user school');
    }
    const studentSchool = args.student_id !== undefined ? ctx.studentSchools?.[String(args.student_id)] : undefined;
    if (studentSchool && studentSchool !== slug) {
      throw new ToolRefusedError('FORBIDDEN', 'student does not belong to school_slug');
    }
  }
}

/**
 * Paid-registration gate (#3805): read the event's ticket price from the
 * detail route and, for a paid event, require the user's confirmation of
 * the total before the charging POST. Free events pass straight through.
 * An unreadable price counts as paid. Returns a Response to send instead
 * of registering, or null to go on with the registration.
 */
async function gatePaidRegistration(
  id: RpcId,
  args: Record<string, unknown>,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<PaidGateOutcome> {
  const quantity = args.quantity ?? 1;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new InvalidParamsError('quantity must be a whole number from 1 to 20');
  }
  const detail = await handleTool({ env, ctx, name: 'get_school_event', args });
  if (!detail?.ok) return backendFailure(id, detail);
  const event = ((detail.data as { data?: unknown })?.data ?? detail.data) as Record<string, unknown> | null;
  const price = event?.ticketPriceCents;
  if (price === 0) return null;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0) {
    throw new ToolRefusedError(
      'UPSTREAM_UNAVAILABLE',
      'The ticket price of this event could not be read, so the charge cannot be confirmed. Register in the Paxaver app.',
    );
  }
  return confirmPaidRegistration(
    id,
    {
      tool: 'register_for_event',
      itemId: String(args.event_id),
      itemName: typeof event?.name === 'string' ? event.name : 'this event',
      unit: 'ticket',
      quantity,
      totalCents: quantity * price,
    },
    ctx,
    env,
    elicitation,
  );
}

/**
 * Paid-program gate (#4634): the same server-side charge confirmation as
 * register_for_event (#3805). A priced program paid from the wallet —
 * the backend default when payment_method is unset — needs the user's
 * confirmed fee before the charging POST. 'card' opens a checkout link
 * instead of debiting the wallet, and free programs pass through. The
 * fee comes from the school program list (the same active set the
 * registration route accepts); a program whose fee cannot be read
 * fails closed. Returns a Response to send instead of registering, or
 * null to go on with the registration.
 */
async function gatePaidProgramRegistration(
  id: RpcId,
  args: Record<string, unknown>,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<PaidGateOutcome> {
  if (args.payment_method === 'card') return null;
  const list = await handleTool({ env, ctx, name: 'list_school_programs', args });
  if (!list?.ok) return backendFailure(id, list);
  const data = (list.data as { data?: unknown })?.data ?? list.data;
  const inner = Array.isArray(data) ? data : (data as { programs?: unknown })?.programs;
  const rows = Array.isArray(inner) ? inner : [];
  const program = rows.find(
    (row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && (row as Record<string, unknown>).id === args.program_id,
  );
  const price = program?.priceCents;
  if (price === 0) return null;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0) {
    throw new ToolRefusedError(
      'UPSTREAM_UNAVAILABLE',
      'The program fee could not be read, so the charge cannot be confirmed. Register in the Paxaver app.',
    );
  }
  return confirmPaidRegistration(
    id,
    {
      tool: 'register_for_program',
      itemId: String(args.program_id),
      itemName: typeof program?.name === 'string' ? program.name : 'this program',
      unit: 'registration',
      quantity: 1,
      totalCents: price,
      studentId: args.student_id === undefined ? undefined : String(args.student_id),
    },
    ctx,
    env,
    elicitation,
  );
}

/**
 * Map a failed backend call to the MCP error response: the consent and
 * validation messages keep their user-safe text, everything else gets
 * the generic sanitized mapping.
 */
function mapBackendError(
  id: RpcId,
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: AppVariables,
  result: ApiCallResult,
): Response {
  const consentMessage = assistantConsentMessage(result, name, args);
  if (consentMessage) {
    return toolFailure(id, { code: 'ASSISTANT_PAYMENTS_DISABLED', message: consentMessage, retryable: false });
  }
  if (name === 'change_lunch_order') {
    const code = backendError(result.data)?.code;
    if (code === 'INSUFFICIENT_BALANCE') {
      return toolFailure(id, toolRefusal('INSUFFICIENT_FUNDS', walletTopUpMessage(env, ctx)));
    }
    const conflict = code ? CHANGE_ORDER_CONFLICTS[code] : undefined;
    if (conflict) return toolFailure(id, toolRefusal('CONFLICT', conflict));
  }
  // Wallet-charging tools are wallet-only: an insufficient-balance
  // rejection must direct the user to top up in the panel — the
  // card-payment link is never surfaced through MCP.
  if (
    WALLET_CHARGE_TOOLS.has(name) &&
    (result.status === 422 || result.status === 409) &&
    /insufficient/i.test(JSON.stringify(result.data ?? ''))
  ) {
    return toolFailure(id, toolRefusal('INSUFFICIENT_FUNDS', walletTopUpMessage(env, ctx)));
  }
  return backendFailure(id, result, VALIDATION_MESSAGE_TOOLS.has(name));
}

// A split-checkout shape: a card payment link or an awaiting_payment
// status means money would move outside the wallet — never relay it.
function hasCardPaymentLink(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    ('paymentUrl' in data || (data as Record<string, unknown>).status === 'awaiting_payment')
  );
}

/**
 * Shape a successful backend call into the MCP tool result: extract the
 * `data` envelope, coerce to the declared outputSchema, and keep the
 * wallet-only guard on pay_lunch_order_draft.
 */
function shapeToolResult(id: RpcId, name: string, env: Env, ctx: AppVariables, result: ApiCallResult): Response {
  // Extract the backend's `data` envelope if present.
  const raw = (result.data as { data?: unknown })?.data ?? result.data;

  // Confirmed-state reporting (#5099): every mutating backend tool gains
  // `operation: {id?, status, confirmed}` — additive, no existing field
  // moves. sign_out is exempt: it is a session call, not a backend write.
  // An unrecognized backend operation status fails the call rather than
  // guessing at the outcome. The field attaches before output coercion so
  // the declared `required` does not log a false schema mismatch.
  let data = raw;
  if (name !== 'sign_out' && getToolPolicy(name)?.mutates) {
    const attached = attachOperation(data);
    if (!attached.ok) {
      return toolFailure(
        id,
        toolRefusal(
          'INTERNAL_SERVER_ERROR',
          'The operation status could not be confirmed. Check the result in Paxaver before trying again.',
        ),
      );
    }
    data = attached.data;
  }

  // Match the declared outputSchema (0/1 flags become booleans; values
  // matching no declared type of a nullable union become null).
  data = coerceOutput(data, ALL_TOOLS.find((t) => t.name === name)?.outputSchema, (mismatch) =>
    console.error(JSON.stringify({ event: 'mcp.output_schema_mismatch', tool: name, ...mismatch })),
  );

  // Wallet-only is enforced backend-side, but a backend that does not
  // yet honor the flag can still return a split-checkout shape. Never
  // relay a card payment link through MCP regardless of deploy order.
  if (name === 'pay_lunch_order_draft' && hasCardPaymentLink(data)) {
    return toolFailure(id, toolRefusal('INSUFFICIENT_FUNDS', walletTopUpMessage(env, ctx)));
  }
  // Same card-checkout guard for order changes: a backend that does not
  // honor walletOnly can return awaiting_payment with a Stripe link.
  // Never relay it — the pending change is finished in the Paxaver app.
  if (name === 'change_lunch_order' && hasCardPaymentLink(data)) {
    return toolFailure(
      id,
      toolRefusal(
        'CONFLICT',
        'A card payment for this order change is pending. Finish or cancel it in the Paxaver app, then try again.',
      ),
    );
  }

  return toolResult(id, name, data);
}

// Settlement currency per region, mirroring the backend's
// currencyForCountry (kept in tools.ts for the report tools).
function confirmationCurrency(country: string | undefined): string {
  return REGION_CURRENCY[country ?? 'ca'] ?? 'CAD';
}

/**
 * Summary text for a change_lunch_order 202: the backend reports the
 * signed delta as direction + amountCents + newTotalCents. Returns ''
 * when the payload does not carry them — the generic confirmation
 * message then applies.
 */
function orderChangeConfirmationSummary(data: unknown, ctx: AppVariables): string {
  const envelope = data as { data?: unknown } | null;
  const inner =
    envelope && typeof envelope === 'object' && envelope.data && typeof envelope.data === 'object'
      ? envelope.data
      : data;
  const p = (inner ?? {}) as Record<string, unknown>;
  const amount =
    typeof p.amountCents === 'number'
      ? p.amountCents
      : typeof p.deltaCents === 'number'
        ? Math.abs(p.deltaCents)
        : null;
  if (amount === null) return '';
  const currency = confirmationCurrency(ctx.country);
  const money = (cents: number) => `${(cents / 100).toFixed(2)} ${currency}`;
  const verb = p.direction === 'refund' ? 'be refunded to' : 'be charged to';
  const total = typeof p.newTotalCents === 'number' ? ` The new order total is ${money(p.newTotalCents)}.` : '';
  return `Confirm the order change: ${money(amount)} will ${verb} your Paxaver wallet.${total}`;
}

/**
 * Relay a backend-confirmation retry (#5086). 'confirm' calls the
 * backend confirm endpoint, which executes the parked operation
 * server-side; 'decline' drops the pending row; 'pending' re-issues the
 * elicitation. The MCP never confirms by itself — the pending id comes
 * only from the signed requestState.
 */
async function relayBackendConfirmation(
  id: RpcId,
  name: string,
  args: Record<string, unknown>,
  ctx: AppVariables,
  env: Env,
  pending: PendingBackendConfirmation,
  correlationId?: string,
): Promise<Response> {
  if (pending.action === 'pending') {
    const again = await backendConfirmationInputRequired(id, pending.pendingId, pending.summary, name, ctx, env);
    if (again) return again;
    return toolError(
      id,
      -32602,
      'The confirmation cannot be shown on this server. The user can approve the action in the Paxaver app.',
    );
  }
  const pendingId = validatePathId(pending.pendingId, 'confirmationId');
  // The confirmation row is single-use, so a stable key per pending id
  // dedupes backend retries of this relay (#5371).
  if (pending.action === 'decline') {
    // A failed cancel is an error, not a decline: the user asked for
    // nothing to happen, so a backend that cannot confirm the drop must
    // surface it instead of reporting the benign decline message.
    const result = await callPaxaverApi(env, ctx, {
      method: 'POST',
      path: `/api/confirmations/${pendingId}/cancel`,
      idempotencyKey: `mcp-cancel-${pendingId}`,
      correlationId,
    });
    if (!result.ok) return mapBackendError(id, name, args, env, ctx, result);
    throw new InvalidParamsError('The user did not confirm the pending action. Nothing was changed.');
  }
  const result = await callPaxaverApi(env, ctx, {
    method: 'POST',
    path: `/api/confirmations/${pendingId}/confirm`,
    idempotencyKey: `mcp-confirm-${pendingId}`,
    correlationId,
  });
  if (!result.ok) return mapBackendError(id, name, args, env, ctx, result);
  return shapeToolResult(id, name, env, ctx, result);
}

/**
 * Paid-donation gate (#5105): the same server-side charge confirmation as
 * the paid registrations. The amount is caller-supplied, so the state
 * binds campaign_id and amount_cents — the confirmation covers exactly
 * what the wallet would lose. The campaign name only decorates the
 * confirmation text and is resolved best-effort from the active campaign
 * list; an unreadable list still confirms against 'this campaign' and the
 * donation route itself rejects an unknown or closed campaign.
 * Returns a Response to send instead of donating, or null to go on.
 */
async function gatePaidDonation(
  id: RpcId,
  args: Record<string, unknown>,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<PaidGateOutcome> {
  const amount = args.amount_cents;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 100) {
    throw new InvalidParamsError('amount_cents must be a whole number of at least 100 cents');
  }
  let itemName = 'this campaign';
  const list = await handleTool({ env, ctx, name: 'list_fundraising_campaigns', args: {} });
  if (list?.ok) {
    const data = (list.data as { data?: unknown })?.data ?? list.data;
    const inner = Array.isArray(data) ? data : (data as { campaigns?: unknown })?.campaigns;
    const rows = Array.isArray(inner) ? (inner as Record<string, unknown>[]) : [];
    const campaign = rows.find((row) => row.id === args.campaign_id);
    if (typeof campaign?.name === 'string' && campaign.name) itemName = campaign.name;
  }
  return confirmPaidRegistration(
    id,
    {
      tool: 'donate_to_campaign',
      itemId: String(args.campaign_id),
      itemName,
      unit: 'donation',
      quantity: 1,
      totalCents: amount,
    },
    ctx,
    env,
    elicitation,
  );
}

export async function dispatchTool(
  c: DispatchContext,
  name: string,
  args: Record<string, unknown>,
  id: RpcId,
  elicitation: ElicitationContext = { form: false },
  correlationId?: string,
): Promise<Response> {
  const env = c.env;
  const ctx = c.var;
  const policy = getToolPolicy(name);

  try {
    // Guided flow (#3682): a retry carrying a valid requestState merges
    // the accepted elicitation values before anything else reads args.
    const elicited = await applyElicitedArgs(args, name, ctx, env, elicitation);

    // Backend confirmation (#5086): a retry that answers a
    // confirmation_required elicitation relays the user's decision to
    // the backend confirm/cancel endpoints instead of re-calling the
    // tool — the backend executes the parked operation once.
    const pendingConfirmation = await pendingBackendConfirmation(elicitation, ctx, env, name);
    if (pendingConfirmation) {
      return await relayBackendConfirmation(id, name, args, ctx, env, pendingConfirmation, correlationId);
    }

    // Verify that user-supplied student_id and school_slug arguments are
    // owned by the authenticated user before dispatching to the backend.
    validateOwnership(args, ctx, (policy?.requiredRoles.length ?? 0) > 0);

    // A call missing required args gets an InputRequiredResult when the
    // client declared form elicitation and every missing arg is
    // primitive; otherwise the usual -32602. Ownership stays ahead of
    // this check, matching the pre-elicitation error order.
    const required = requiredArgsFor(name);
    const missing = missingRequiredArgs(args, required);
    if (missing.length > 0) {
      if (elicited) {
        return toolError(id, -32602, `Missing required parameter(s): ${missing.join(', ')}`);
      }
      const inputRequired = await buildInputRequired(id, name, missing, ctx, env, elicitation);
      if (inputRequired) return inputRequired;
      return toolError(id, -32602, `Missing required parameter(s): ${missing.join(', ')}`);
    }

    // Paid gates run before the key is derived: an accepted signed state
    // becomes the idempotency scope, so a retry of the same confirmation
    // after a bucket rollover stays one backend operation (#5876).
    const paidOutcome =
      name === 'register_for_event'
        ? await gatePaidRegistration(id, args, ctx, env, elicitation)
        : name === 'register_for_program'
          ? await gatePaidProgramRegistration(id, args, ctx, env, elicitation)
          : name === 'donate_to_campaign'
            ? await gatePaidDonation(id, args, ctx, env, elicitation)
            : null;
    if (paidOutcome instanceof Response) return paidOutcome;
    const verifiedState = paidOutcome && 'verifiedState' in paidOutcome ? paidOutcome.verifiedState : undefined;

    const idempotencyKey = policy?.mutates
      ? await makeIdempotencyKey(name, args, ctx, Date.now(), verifiedState)
      : undefined;

    const result: ApiCallResult | undefined = await handleTool({
      env,
      ctx,
      name,
      args,
      idempotencyKey,
      correlationId,
    });

    if (result === undefined) {
      return toolError(id, -32601, `Unknown tool: ${name}`);
    }

    if (!result.ok) {
      if (result.status === 409) {
        const reconciled = await reconcileConflict(name, args, { env, ctx, correlationId });
        if (reconciled) return reconciledResponse(id, name, args, reconciled);
      }
      return mapBackendError(id, name, args, env, ctx, result);
    }

    // A 202 confirmation_required (#5086) parks the operation
    // server-side: the response is the elicitation or the app-approval
    // result, never the operation result.
    if (result.status === 202) {
      const confirmation = parseBackendConfirmation(result.data);
      if (confirmation) {
        // The order-change 202 carries the priced delta but no prose
        // summary; state the direction and amounts so the in-chat
        // confirmation shows what the wallet will do (#5103).
        if (name === 'change_lunch_order' && !confirmation.summary) {
          confirmation.summary = orderChangeConfirmationSummary(result.data, ctx);
        }
        return buildBackendConfirmation(id, confirmation, name, ctx, env, elicitation);
      }
    }

    return shapeToolResult(id, name, env, ctx, result);
  } catch (err) {
    if (err instanceof InvalidParamsError) {
      return toolError(id, -32602, err.message);
    }
    if (err instanceof ToolRefusedError) {
      return toolFailure(id, toolRefusal(err.code, err.message));
    }
    // Never leak internal error details to the AI client.
    console.error(`[dispatchTool] ${name} error:`, err instanceof Error ? err.message : String(err));
    return toolError(id, -32603, 'The request could not be completed. Please try again later.');
  }
}
