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

export interface ElicitationContext {
  /** Client declared form-mode elicitation in _meta clientCapabilities. */
  form: boolean;
  inputResponses?: unknown;
  requestState?: unknown;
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

/** Sign a state payload with the server key (unsigned when no key is set). */
async function signState(payload: Record<string, unknown>, ctx: AppVariables, env: Env): Promise<string> {
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const key = env.INTERNAL_SERVICE_SECRET ?? ctx.userToken ?? '';
  const signature = key ? await hmacSha256(key, payloadB64) : '';
  return signature ? `${payloadB64}.${signature}` : payloadB64;
}

/** The payload of a state this server signed, or null (forged, malformed, no key). */
async function verifyState(state: unknown, ctx: AppVariables, env: Env): Promise<Record<string, unknown> | null> {
  if (typeof state !== 'string' || !state) return null;
  const dot = state.lastIndexOf('.');
  const payloadB64 = dot > 0 ? state.slice(0, dot) : state;
  const signature = dot > 0 ? state.slice(dot + 1) : '';
  const key = env.INTERNAL_SERVICE_SECRET ?? ctx.userToken ?? '';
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
  if (!elicitation.form || !allElicitable(toolName, missing)) return null;

  const properties: Record<string, unknown> = {};
  for (const arg of missing) {
    const prop = elicitableProperty(toolName, arg);
    if (prop) properties[arg] = sanitizeSchema(prop);
  }

  const requestState = await signState(
    { v: 1, u: ctx.userId, t: toolName, f: missing, exp: Date.now() + STATE_TTL_MS },
    ctx,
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
  const parsed = await verifyState(elicitation.requestState, ctx, env);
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
  tool: 'register_for_event' | 'register_for_program';
  /** Priced item id (event or program). */
  itemId: string;
  itemName: string;
  /** Singular unit noun for the confirmation text ('ticket', 'registration'). */
  unit: string;
  quantity: number;
  totalCents: number;
  /** Student the charge is for (per-student programs) — the confirmation is bound to it. */
  studentId?: string;
}

/**
 * Server-side confirmation gate for a paid registration (#3805 events,
 * #4634 programs). The requiresConfirmation flag in tools/list is
 * advisory, so text that reaches the model (for example an event
 * description or a program name) could otherwise make it charge the
 * wallet without the user. Before the charge, the user must accept a
 * form elicitation that states the total.
 *
 * Returns null when the call carries an accepted confirmation bound to
 * this user, tool, item, quantity and total. Returns an
 * InputRequiredResult when the client takes form elicitation and the
 * call has no confirmation yet. Throws InvalidParamsError (no charge)
 * when the user declined, the state is forged, expired or does not
 * match, or the client cannot show the form (fail closed).
 */
export async function confirmPaidRegistration(
  id: RpcId,
  reg: PaidRegistration,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<Response | null> {
  // Paid states must be signed with the server-only secret — the
  // userToken fallback would let the client mint its own confirmation
  // (#4737). Without it there is no safe key, so fail closed; the
  // fallback stays for the missing-arguments flow.
  if (!env.INTERNAL_SERVICE_SECRET) {
    throw new InvalidParamsError('Paid registration cannot be confirmed on this server. Register in the Paxaver app.');
  }
  const state = elicitation.requestState;
  const parsed = await verifyState(state, ctx, env);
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
        `The charge confirmation expired or does not match this registration. Call ${reg.tool} again.`,
      );
    }
    const responses = elicitation.inputResponses;
    const entry =
      responses && typeof responses === 'object' ? (responses as Record<string, unknown>)[CONFIRM_KEY] : undefined;
    const result = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const content =
      result.content && typeof result.content === 'object' ? (result.content as Record<string, unknown>) : {};
    if (result.action === 'accept' && content.confirm === true) return null;
    throw new InvalidParamsError('The user did not confirm the charge. Nothing was registered.');
  }

  if (!elicitation.form) {
    throw new InvalidParamsError(
      'Paid registration needs the user to confirm the charge in the client, and this client cannot show the confirmation form. Register in the Paxaver app.',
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
    ctx,
    env,
  );
  const total = (reg.totalCents / 100).toFixed(2);
  const unitWord = reg.quantity === 1 ? reg.unit : `${reg.unit}s`;
  const name = reg.itemName.slice(0, 200);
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
            requestedSchema: {
              type: 'object',
              properties: {
                confirm: {
                  type: 'boolean',
                  title: `Charge ${total} to my wallet`,
                  description: `Pay ${total} for ${reg.quantity} ${unitWord}.`,
                },
              },
              required: ['confirm'],
            },
          },
        },
      },
      requestState,
    },
  });
}

/** Key under which the menu-publish confirmation arrives in inputResponses. */
const PUBLISH_CONFIRM_KEY = 'confirm_publish';
const PUBLISH_STATE_KIND = 'menu_publish';

export interface MenuPublishTarget {
  /** Publishing tool — the confirmation state is bound to it. */
  tool: 'publish_menu';
  /** School the publish runs for — the state is bound to it. */
  schoolSlug: string;
  /** Publish date (UTC) — the backend's once-per-day lock day. */
  date: string;
  /** Menu items scheduled for that date, stated in the confirmation. */
  menuItemCount: number;
}

/**
 * Server-side confirmation gate for publish_menu (#5112). Publish sends
 * vendor reports, marks labels sent and cancels expired orders, and the
 * requiresConfirmation flag in tools/list is advisory — so the user must
 * accept a form elicitation that names the school, the date and the day's
 * menu size before the POST runs. The state binds the confirmation to
 * this user, tool, school, date and menu size, exactly like
 * confirmPaidRegistration.
 *
 * Returns null when the call carries an accepted confirmation bound to
 * this user, tool, school, date and menu size. Returns an
 * InputRequiredResult when the client takes form elicitation and the
 * call has no confirmation yet. Throws InvalidParamsError (no publish)
 * when the user declined, the state is forged, expired or does not
 * match, or the client cannot show the form (fail closed).
 */
export async function confirmMenuPublish(
  id: RpcId,
  pub: MenuPublishTarget,
  ctx: AppVariables,
  env: Env,
  elicitation: ElicitationContext,
): Promise<Response | null> {
  // Publish states must be signed with the server-only secret — the
  // userToken fallback would let the client mint its own confirmation
  // (#4737). Without it there is no safe key, so fail closed.
  if (!env.INTERNAL_SERVICE_SECRET) {
    throw new InvalidParamsError('Menu publish cannot be confirmed on this server. Publish in the Paxaver app.');
  }
  const state = elicitation.requestState;
  const parsed = await verifyState(state, ctx, env);
  // A state of another kind (the missing-args or paid-charge flow) is
  // not a publish confirmation.
  const isPublishState = parsed?.k === PUBLISH_STATE_KIND;

  if (typeof state === 'string' && state && parsed === null) {
    throw new InvalidParamsError(`The publish confirmation is not valid. Call ${pub.tool} again.`);
  }

  if (parsed && isPublishState) {
    if (
      parsed.v !== 1 ||
      parsed.u !== ctx.userId ||
      parsed.t !== pub.tool ||
      parsed.s !== pub.schoolSlug ||
      parsed.d !== pub.date ||
      parsed.n !== pub.menuItemCount ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      throw new InvalidParamsError(
        `The publish confirmation expired or does not match this publish. Call ${pub.tool} again.`,
      );
    }
    const responses = elicitation.inputResponses;
    const entry =
      responses && typeof responses === 'object'
        ? (responses as Record<string, unknown>)[PUBLISH_CONFIRM_KEY]
        : undefined;
    const result = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const content =
      result.content && typeof result.content === 'object' ? (result.content as Record<string, unknown>) : {};
    if (result.action === 'accept' && content.confirm === true) return null;
    throw new InvalidParamsError('The user did not confirm the publish. Nothing was published.');
  }

  if (!elicitation.form) {
    throw new InvalidParamsError(
      'Publishing the menu needs the user to confirm in the client, and this client cannot show the confirmation form. Publish in the Paxaver app.',
    );
  }

  const requestState = await signState(
    {
      v: 1,
      k: PUBLISH_STATE_KIND,
      u: ctx.userId,
      t: pub.tool,
      s: pub.schoolSlug,
      d: pub.date,
      n: pub.menuItemCount,
      exp: Date.now() + STATE_TTL_MS,
    },
    ctx,
    env,
  );
  const itemWord = pub.menuItemCount === 1 ? 'menu item' : 'menu items';
  return Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'input_required',
      inputRequests: {
        [PUBLISH_CONFIRM_KEY]: {
          method: 'elicitation/create',
          params: {
            mode: 'form',
            message: `Confirm publish: finalize the menu for ${pub.schoolSlug} on ${pub.date}. ${pub.menuItemCount} ${itemWord} are scheduled for that date. Publishing sends vendor reports, marks labels sent and cancels expired orders; the school can publish once per day.`,
            requestedSchema: {
              type: 'object',
              properties: {
                confirm: {
                  type: 'boolean',
                  title: `Publish the ${pub.date} menu for ${pub.schoolSlug}`,
                  description: `Send vendor reports and cancel expired orders for ${pub.date}.`,
                },
              },
              required: ['confirm'],
            },
          },
        },
      },
      requestState,
    },
  });
}
