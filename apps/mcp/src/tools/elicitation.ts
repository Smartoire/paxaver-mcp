/**
 * MCP elicitation spike (#3682): when a tools/call is missing required
 * arguments and the client declared form-mode elicitation, answer with an
 * InputRequiredResult (multi round-trip requests) instead of -32602. The
 * client collects the values and retries the same call with
 * `params.inputResponses` + `params.requestState`; the signed state binds
 * the retry to this user, tool, field set and a short TTL. Clients
 * without the capability keep the plain -32602 invalid-params error.
 *
 * Form mode accepts flat objects with primitive properties only, so a
 * missing arg whose schema is an array or object (for example `items`)
 * falls back to -32602 — the model asks for it in conversation instead.
 */

import { ALL_TOOLS } from '../schemas.js';
import type { Env, AppVariables } from '../env.js';
import type { RpcId } from './shared.js';
import { InvalidParamsError } from './shared.js';
import { cleanUntrustedText } from '../lib/untrusted.js';

export interface ElicitationContext {
  /** Client declared form-mode elicitation in _meta clientCapabilities. */
  form: boolean;
  inputResponses?: unknown;
  requestState?: unknown;
  /** Result of applyElicitedArgs: the call is a valid retry of a missing-args elicitation. */
  merged?: boolean;
}

/** Key under which the elicited argument values arrive in inputResponses. */
const INPUT_KEY = 'tool_args';
const STATE_TTL_MS = 15 * 60 * 1000;
const PRIMITIVE_TYPES = new Set(['string', 'number', 'integer', 'boolean']);

// Keys a form-mode requestedSchema may carry (the spec's primitive subset).
const SCHEMA_KEYS = [
  'type',
  'title',
  'description',
  'format',
  'default',
  'enum',
  'oneOf',
  'anyOf',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
];

function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): string | null {
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function hmacSha256(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
  return b64urlEncode(String.fromCharCode(...new Uint8Array(sig)));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Sign a state payload with the server key. States are HMAC-signed with
 * INTERNAL_SERVICE_SECRET only — never with the caller's token, which the
 * client controls (#5086). Without the secret the payload goes out
 * unsigned; verifyState refuses it, so the flow fails closed.
 */
async function signState(payload: Record<string, unknown>, env: Env): Promise<string> {
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const key = env.INTERNAL_SERVICE_SECRET;
  const signature = key ? await hmacSha256(key, payloadB64) : '';
  return signature ? `${payloadB64}.${signature}` : payloadB64;
}

/** The payload of a state this server signed, or null (forged, malformed, no key). */
async function verifyState(state: unknown, env: Env): Promise<Record<string, unknown> | null> {
  if (typeof state !== 'string' || !state) return null;
  const dot = state.lastIndexOf('.');
  const payloadB64 = dot > 0 ? state.slice(0, dot) : state;
  const signature = dot > 0 ? state.slice(dot + 1) : '';
  const key = env.INTERNAL_SERVICE_SECRET;
  if (!key) return null;
  const expected = await hmacSha256(key, payloadB64);
  if (!timingSafeEqual(signature, expected)) return null;
  const decoded = b64urlDecode(payloadB64);
  if (!decoded) return null;
  try {
    const parsed: unknown = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Required args absent from the call (same emptiness rule as requireArgs). */
export function missingRequiredArgs(args: Record<string, unknown>, required: string[]): string[] {
  return required.filter((n) => args[n] === undefined || args[n] === null || args[n] === '');
}

/** The arg's declared inputSchema property, when it is a primitive type. */
function elicitableProperty(toolName: string, argName: string): Record<string, unknown> | null {
  const tool = ALL_TOOLS.find((t) => t.name === toolName);
  const prop = tool?.inputSchema.properties?.[argName];
  if (!prop || typeof prop !== 'object') return null;
  const p = prop as Record<string, unknown>;
  const type = Array.isArray(p.type) ? p.type.find((t) => t !== 'null') : p.type;
  return typeof type === 'string' && PRIMITIVE_TYPES.has(type) ? p : null;
}

/** True when every missing arg can be collected through a form elicitation. */
export function allElicitable(toolName: string, missing: string[]): boolean {
  return missing.length > 0 && missing.every((arg) => elicitableProperty(toolName, arg) !== null);
}

function sanitizeSchema(prop: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SCHEMA_KEYS) {
    if (prop[key] !== undefined) out[key] = prop[key];
  }
  return out;
}

/**
 * Build the InputRequiredResult for a call missing required args, or null
 * when the client cannot take elicitation or an arg is not primitive.
 */
export async function buildInputRequired(
  id: RpcId,
  toolName: string,
  missing: string[],
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<Response | null> {
  // Without the server secret no state can be signed or verified — fail
  // closed to the plain -32602 rather than issue a round-trip that can
  // never complete.
  if (!env.INTERNAL_SERVICE_SECRET) return null;
  if (!elicitation.form || !allElicitable(toolName, missing)) return null;

  const properties: Record<string, unknown> = {};
  for (const arg of missing) {
    const prop = elicitableProperty(toolName, arg);
    if (prop) properties[arg] = sanitizeSchema(prop);
  }

  const requestState = await signState(
    { v: 1, u: ctx.userId, t: toolName, f: missing, exp: Date.now() + STATE_TTL_MS },
    env,
  );

  return Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'input_required',
      inputRequests: {
        [INPUT_KEY]: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message: `Paxaver needs the following to continue: ${missing.join(', ')}.`,
            requestedSchema: { type: 'object', properties, required: missing },
          },
        },
      },
      requestState,
    },
  });
}

/**
 * Verify requestState and merge accepted elicitation content into args.
 * Returns true only for a state this server minted for this user and
 * tool inside its TTL — anything else is ignored (the call then fails
 * on its missing args as usual).
 */
export async function applyElicitedArgs(
  args: Record<string, unknown>,
  toolName: string,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<boolean> {
  const parsed = await verifyState(elicitation.requestState, env);
  if (
    !parsed ||
    parsed.v !== 1 ||
    parsed.k !== undefined ||
    parsed.u !== ctx.userId ||
    parsed.t !== toolName ||
    typeof parsed.exp !== 'number' ||
    parsed.exp < Date.now() ||
    !Array.isArray(parsed.f)
  ) {
    return false;
  }
  const fields = (parsed.f as unknown[]).filter((f): f is string => typeof f === 'string');

  const responses = elicitation.inputResponses;
  const entry =
    responses && typeof responses === 'object' ? (responses as Record<string, unknown>)[INPUT_KEY] : undefined;
  if (!entry || typeof entry !== 'object') return true; // valid retry, nothing accepted
  const result = entry as Record<string, unknown>;
  if (result.action !== 'accept') return true; // declined/cancelled — leave args missing
  const content = result.content;
  if (content && typeof content === 'object') {
    const values = content as Record<string, unknown>;
    for (const field of fields) {
      if (values[field] !== undefined) args[field] = values[field];
    }
  }
  return true;
}

/** Key under which the paid-registration confirmation arrives in inputResponses. */
const CONFIRM_KEY = 'confirm_charge';
const PAID_STATE_KIND = 'paid_registration';

export interface PaidRegistration {
  /** Charging tool — the confirmation state is bound to it. */
  tool: 'register_for_event' | 'register_for_program' | 'donate_to_campaign';
  /** Priced item id (event, program or campaign). */
  itemId: string;
  itemName: string;
  /** Singular unit noun for the confirmation text ('ticket', 'registration', 'donation'). */
  unit: string;
  quantity: number;
  totalCents: number;
  /** Student the charge is for (per-student programs) — the confirmation is bound to it. */
  studentId?: string;
}

/**
 * What a paid gate hands back to the dispatcher: a Response to send
 * instead of charging, the verified signed state to scope the
 * idempotency key (#5876), or null to proceed with the bucket key.
 */
export type PaidGateOutcome = Response | { verifiedState: string } | null;

/**
 * Server-side confirmation gate for a wallet charge (#3805 events,
 * #4634 programs, #5105 campaign donations). The requiresConfirmation
 * flag in tools/list is
 * advisory, so text that reaches the model (for example an event
 * description or a program name) could otherwise make it charge the
 * wallet without the user. Before the charge, the user must accept a
 * form elicitation that states the total.
 *
 * Returns { verifiedState } — the accepted signed state — when the
 * call carries an accepted confirmation bound to this user, tool,
 * item, quantity and total; the dispatcher derives the idempotency
 * key from it so a retry after a bucket rollover is the same backend
 * operation (#5876). Returns an InputRequiredResult when the client
 * takes form elicitation and the call has no confirmation yet.
 * Throws InvalidParamsError (no charge) when the user declined, the
 * state is forged, expired or does not match, or the client cannot
 * show the form (fail closed).
 */
export async function confirmPaidRegistration(
  id: RpcId,
  reg: PaidRegistration,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<PaidGateOutcome> {
  // Paid states must be signed with the server-only secret — a key the
  // client controls would let it mint its own confirmation (#4737,
  // #5086). Without it there is no safe key, so fail closed.
  if (!env.INTERNAL_SERVICE_SECRET) {
    throw new InvalidParamsError('This charge cannot be confirmed on this server. Finish it in the Paxaver app.');
  }
  const state = elicitation.requestState;
  const parsed = await verifyState(state, env);
  // A state of another kind (the missing-args flow) is not a confirmation.
  const isPaidState = parsed?.k === PAID_STATE_KIND;

  if (typeof state === 'string' && state && parsed === null) {
    throw new InvalidParamsError(`The charge confirmation is not valid. Call ${reg.tool} again.`);
  }

  if (parsed && isPaidState) {
    if (
      parsed.v !== 1 ||
      parsed.u !== ctx.userId ||
      parsed.t !== reg.tool ||
      parsed.i !== reg.itemId ||
      parsed.q !== reg.quantity ||
      parsed.c !== reg.totalCents ||
      parsed.s !== reg.studentId ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      throw new InvalidParamsError(
        `The charge confirmation expired or does not match this charge. Call ${reg.tool} again.`,
      );
    }
    const responses = elicitation.inputResponses;
    const entry =
      responses && typeof responses === 'object' ? (responses as Record<string, unknown>)[CONFIRM_KEY] : undefined;
    const result = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const content =
      result.content && typeof result.content === 'object' ? (result.content as Record<string, unknown>) : {};
    if (result.action === 'accept' && content.confirm === true) {
      // A verified state is a string — verifyState rejects anything else.
      return { verifiedState: state as string };
    }
    throw new InvalidParamsError('The user did not confirm the charge. Nothing was charged.');
  }

  if (!elicitation.form) {
    throw new InvalidParamsError(
      'This charge needs the user to confirm the total in the client, and this client cannot show the confirmation form. Finish it in the Paxaver app.',
    );
  }

  const requestState = await signState(
    {
      v: 1,
      k: PAID_STATE_KIND,
      u: ctx.userId,
      t: reg.tool,
      i: reg.itemId,
      q: reg.quantity,
      c: reg.totalCents,
      s: reg.studentId,
      exp: Date.now() + STATE_TTL_MS,
    },
    env,
  );
  const total = (reg.totalCents / 100).toFixed(2);
  const unitWord = reg.quantity === 1 ? reg.unit : `${reg.unit}s`;
  // The item name is school-entered free text — strip invisible and
  // bidi characters before it reaches the confirmation message (#5379).
  const name = cleanUntrustedText(reg.itemName).slice(0, 200);
  return Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'input_required',
      inputRequests: {
        [CONFIRM_KEY]: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message: `Confirm payment: ${reg.quantity} ${unitWord} for "${name}". ${total} will be charged to your Paxaver wallet.`,
            // No `required`: clients treat a required boolean differently (#6241).
            requestedSchema: {
              type: 'object',
              properties: {
                confirm: {
                  type: 'boolean',
                  title: `Charge ${total} to my wallet`,
                  description: `Pay ${total} for ${reg.quantity} ${unitWord}.`,
                },
              },
            },
          },
        },
      },
      requestState,
    },
  });
}

// ─── Backend confirmation relay (#5086) ─────────────────────────
//
// The backend can answer a mutating call with HTTP 202 and a
// confirmation_required body: the operation is parked server-side and
// waits for the user's decision. The MCP relays that decision — it
// never confirms by itself. The pending id lives only inside the
// signed requestState, never in tool-result text the model could
// replay; the backend enforces single use, expiry and the amount.

/** Key under which the backend-confirmation answer arrives in inputResponses. */
const CONFIRM_PENDING_KEY = 'confirm_pending';
const BACKEND_CONFIRM_KIND = 'backend_confirmation';

export interface BackendConfirmation {
  /** Server-side pending id — relayed to /api/confirmations/:id/*. */
  pendingId: string;
  /** Backend-built summary (amount, item, audience) shown to the user. */
  summary: string;
  expiresAt: string | null;
  /** The school the parked request named; the backend answers only for the same school. */
  schoolSlug?: string;
}

const CONFIRMATION_MARKERS = new Set(['confirmation_required', 'CONFIRMATION_REQUIRED']);
const PENDING_ID_KEYS = ['pendingId', 'pending_id', 'confirmationId', 'confirmation_id', 'id'];
const SUMMARY_KEYS = ['summary', 'message', 'description', 'text'];
const EXPIRY_KEYS = ['expiresAt', 'expires_at', 'expiry', 'expires'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function markedConfirmation(obj: Record<string, unknown>): boolean {
  return (
    obj.confirmationRequired === true ||
    obj.confirmation_required === true ||
    CONFIRMATION_MARKERS.has(String(obj.code ?? '')) ||
    CONFIRMATION_MARKERS.has(String(obj.type ?? '')) ||
    CONFIRMATION_MARKERS.has(String(obj.status ?? ''))
  );
}

function firstString(sources: Record<string, unknown>[], keys: string[]): string | undefined {
  for (const src of sources) {
    for (const key of keys) {
      const value = src[key];
      if (typeof value === 'string' && value) return value;
    }
  }
  return undefined;
}

/**
 * Find the confirmation_required payload in a 202 response body. The
 * backend envelope can carry it at the top level, under `data`, or as
 * an error object with `details`; every shape is checked so a contract
 * detail does not silently disable the gate.
 */
export function parseBackendConfirmation(data: unknown): BackendConfirmation | null {
  if (!isRecord(data)) return null;
  const candidates: Record<string, unknown>[] = [data];
  for (const key of ['data', 'error'] as const) {
    const inner = data[key];
    if (isRecord(inner)) {
      candidates.push(inner);
      if (isRecord(inner.details)) candidates.push(inner.details);
    }
  }
  for (const candidate of candidates) {
    if (!markedConfirmation(candidate)) continue;
    // Field lookup reads the candidate and one `details` level down.
    const sources = [candidate];
    if (isRecord(candidate.details)) sources.push(candidate.details);
    const pendingId = firstString(sources, PENDING_ID_KEYS);
    if (!pendingId) continue;
    return {
      pendingId,
      summary: (firstString(sources, SUMMARY_KEYS) ?? '').slice(0, 500),
      expiresAt: firstString(sources, EXPIRY_KEYS) ?? null,
    };
  }
  return null;
}

function completeResult(id: RpcId, payload: Record<string, unknown>, untrustedPaths: string[] = []): Response {
  const result: Record<string, unknown> = {
    resultType: 'complete',
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
  if (untrustedPaths.length > 0) {
    result._meta = { 'io.paxaver/untrustedFields': untrustedPaths };
  }
  return Response.json({ jsonrpc: '2.0', id, result });
}

/**
 * The InputRequiredResult that asks the user to confirm a backend
 * pending operation, or null when the server has no signing secret
 * (the state could never be verified — fail closed).
 */
export async function backendConfirmationInputRequired(
  id: RpcId,
  conf: Pick<BackendConfirmation, 'pendingId' | 'summary' | 'schoolSlug'>,
  toolName: string,
  ctx: AppVariables,
  env: Env,
): Promise<Response | null> {
  if (!env.INTERNAL_SERVICE_SECRET) return null;
  const cleanSummary = cleanUntrustedText(conf.summary);
  const requestState = await signState(
    {
      v: 1,
      k: BACKEND_CONFIRM_KIND,
      u: ctx.userId,
      t: toolName,
      p: conf.pendingId,
      s: conf.schoolSlug,
      m: cleanSummary.slice(0, 500),
      exp: Date.now() + STATE_TTL_MS,
    },
    env,
  );
  const message = cleanSummary || 'Paxaver needs the user to confirm this action before it runs.';
  return Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'input_required',
      inputRequests: {
        [CONFIRM_PENDING_KEY]: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message,
            // No `required`: clients treat a required boolean differently (#6241).
            requestedSchema: {
              type: 'object',
              properties: {
                confirm: {
                  type: 'boolean',
                  title: 'Confirm this action',
                  description: message,
                },
              },
            },
          },
        },
      },
      requestState,
    },
  });
}

/**
 * Turn a backend 202 confirmation_required into the client response.
 * Form-elicitation clients get an in-chat confirmation bound to the
 * pending id; every other client — and a server without the signing
 * secret — gets a complete result that sends the user to approve in
 * the Paxaver app. Neither path completes the operation without the
 * user.
 */
export async function buildBackendConfirmation(
  id: RpcId,
  conf: BackendConfirmation,
  toolName: string,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<Response> {
  if (elicitation.form) {
    const inputRequired = await backendConfirmationInputRequired(id, conf, toolName, ctx, env);
    if (inputRequired) return inputRequired;
  }
  // The backend summary can embed school-entered names — strip invisible
  // and bidi characters and mark the field as untrusted (#5379).
  const summary = cleanUntrustedText(conf.summary);
  const payload: Record<string, unknown> = {
    status: 'confirmation_required',
    pendingId: conf.pendingId,
    ...(conf.schoolSlug ? { schoolSlug: conf.schoolSlug } : {}),
    summary: summary || null,
    expiresAt: conf.expiresAt,
    approval: 'paxaver_app',
    message:
      'This action is waiting for the user to approve it in the Paxaver app. ' +
      'Ask the user to approve it there; the action completes only after that approval.',
  };
  return completeResult(id, payload, summary ? ['summary'] : []);
}

export interface PendingBackendConfirmation {
  pendingId: string;
  summary: string;
  schoolSlug?: string;
  action: 'confirm' | 'decline' | 'pending';
}

/**
 * Read a backend-confirmation retry: the requestState must be one this
 * server minted for this user and tool inside its TTL. Returns null
 * for absent, forged or other-kind states so the call flows on
 * normally; a valid state with no decisive answer reports 'pending'
 * so the caller can re-issue the elicitation.
 */
export async function pendingBackendConfirmation(
  elicitation: ElicitationContext,
  ctx: AppVariables,
  env: Env,
  toolName: string,
): Promise<PendingBackendConfirmation | null> {
  const parsed = await verifyState(elicitation.requestState, env);
  if (!parsed || parsed.k !== BACKEND_CONFIRM_KIND) return null;
  if (
    parsed.v !== 1 ||
    parsed.u !== ctx.userId ||
    parsed.t !== toolName ||
    typeof parsed.p !== 'string' ||
    !parsed.p ||
    typeof parsed.exp !== 'number' ||
    parsed.exp < Date.now()
  ) {
    return null;
  }
  const pending = {
    pendingId: parsed.p,
    summary: typeof parsed.m === 'string' ? parsed.m : '',
    schoolSlug: typeof parsed.s === 'string' ? parsed.s : undefined,
  };
  const responses = elicitation.inputResponses;
  const entry =
    responses && typeof responses === 'object'
      ? (responses as Record<string, unknown>)[CONFIRM_PENDING_KEY]
      : undefined;
  const result = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
  const content =
    result.content && typeof result.content === 'object' ? (result.content as Record<string, unknown>) : {};
  if (result.action === 'accept' && content.confirm === true) {
    return { ...pending, action: 'confirm' };
  }
  // An accept without the tick is a no, the same as a decline (#6241).
  if (result.action === 'accept' || result.action === 'decline' || result.action === 'cancel') {
    return { ...pending, action: 'decline' };
  }
  return { ...pending, action: 'pending' };
}
