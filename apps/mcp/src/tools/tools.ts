/**
 * Tool handlers.
 *
 * Maps each MCP tool name to a Paxaver backend API request via a
 * declarative spec table — one entry per tool carrying the method, path,
 * required args, and optional body/query/result mappers. The MCP server
 * contains NO business logic.
 */

import { callPaxaverApi } from '../api/client.js';
import type { ApiCallOptions, ApiCallResult } from '../api/client.js';
import { targetSchoolFor } from '../auth/school-roles.js';
import type { AppVariables, Env } from '../env.js';
import { getToolPolicy } from '../lib/policies.js';
import { regionBaseUrl } from '../lib/regions.js';
import type { ToolHandlerArgs } from './shared.js';
import { requireArgs, validatePathId, InvalidParamsError, ToolRefusedError } from './shared.js';
import { signOut } from './sign-out.js';
import { copyMenuMonth } from './menu-setup.js';
import { FAMILY_BENEFITS_TOOLS } from '../content/family-benefits.js';
import { familyBenefitsResult } from './family-benefits.js';
import { mapOperationStatus } from './operation-results.js';

type Args = Record<string, unknown>;

/**
 * Declarative spec for a tool → backend route mapping.
 */
interface ToolSpec {
  method: ApiCallOptions['method'];
  /**
   * Backend path — a static string, a `:arg` template (each placeholder
   * validated by validatePathId), or derived from args/context.
   */
  path: string | ((args: Args, ctx: AppVariables) => string);
  /** MCP args that must be present; missing values fail with -32602. */
  required?: string[];
  /** Request body builder. */
  body?: (args: Args, ctx: AppVariables) => unknown;
  /** Query-string builder; undefined values are dropped by the client. */
  query?: (args: Args, ctx: AppVariables) => Record<string, string | undefined>;
  /** Post-process the API result in place (e.g. strip PII fields). */
  after?: (result: ApiCallResult, args: Args, ctx: AppVariables, env: Env) => void;
}

// The backend prices every draft item from the daily menu and ignores a
// client-sent priceCents — never forward one. Items still need
// camelCase keys: menuItemId / menuItemName / quantity, plus the menu
// picks (selectedChoices) a choice group asks for. selectedChoices stays
// undefined when the caller sent none, so the key never reaches the wire.
function mapDraftItems(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return (items as Record<string, unknown>[]).map((i) => ({
    menuItemId: i.menu_item_id ?? i.menuItemId,
    menuItemName: i.menu_item_name ?? i.menuItemName,
    quantity: i.quantity,
    selectedChoices: mapSelectedChoices(i.selected_choices ?? i.selectedChoices),
    // Topping names only; the backend prices them. Undefined when absent.
    selectedToppings: i.selected_toppings ?? i.selectedToppings,
  }));
}

// Choice picks arrive as {group_id, option_id} (camelCase also accepted);
// the backend reads {groupId, optionId} and re-derives the names and price
// adjustments from the menu, so only the two ids are forwarded.
function mapSelectedChoices(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((sel) => {
    const s = (sel ?? {}) as Record<string, unknown>;
    return { groupId: s.group_id ?? s.groupId, optionId: s.option_id ?? s.optionId };
  });
}

// change_lunch_order resubmits the whole item list of a finalized order.
// Same pricing rules as drafts — the backend reprices from the menu and
// ignores client prices — but priced toppings must round-trip, so
// selected_toppings passes through where mapDraftItems drops it.
function mapChangeItems(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return (items as Record<string, unknown>[]).map((i) => {
    const toppings = i.selected_toppings ?? i.selectedToppings;
    return {
      menuItemId: i.menu_item_id ?? i.menuItemId,
      menuItemName: i.menu_item_name ?? i.menuItemName,
      quantity: i.quantity,
      selectedChoices: mapSelectedChoices(i.selected_choices ?? i.selectedChoices),
      selectedToppings: Array.isArray(toppings) ? toppings : undefined,
    };
  });
}

// student_id defaults to the user's only student; with several it must be
// explicit.
function defaultStudentId(args: Args, ctx: AppVariables): unknown {
  return (args.student_id as string | undefined) ?? (ctx.studentIds?.length === 1 ? ctx.studentIds[0] : undefined);
}

// Last calendar day of a YYYY-MM month (day 0 of the next month, in UTC).
// Malformed input yields undefined, so no end bound is sent.
function lastDayOfMonth(month: string): string | undefined {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return undefined;
  const [, year, mm] = match;
  const day = new Date(Date.UTC(Number(year), Number(mm), 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, '0')}`;
}

// YYYY-MM-DD that is a real calendar day (rejects 2026-02-30).
function isoDay(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value : '';
  const time = Date.parse(text);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) {
    throw new InvalidParamsError(`${name} must be a date as YYYY-MM-DD`);
  }
  return text;
}

// Optional date: undefined and null pass through unchanged (null clears).
function optionalIsoDay(value: unknown, name: string): unknown {
  return value === undefined || value === null ? value : isoDay(value, name);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
}

// Interpolate `:arg` placeholders in a path template with validated values.
function resolvePath(template: string, args: Args): string {
  return template.replace(/:([A-Za-z0-9_]+)/g, (_, key: string) => validatePathId(args[key], key));
}

/**
 * Public wallet top-up hand-off URL for the caller's region. This is a
 * static page on the regional Paxaver site — never a checkout-session or
 * card-payment URL.
 */
function walletTopUpUrl(env: Env, ctx: AppVariables): string {
  return new URL('/wallet/top-up', regionBaseUrl(env, ctx.country)).toString();
}

// Backend list endpoints return `data` plus a `pagination` envelope sibling.
// The dispatcher forwards only `data`, so fold the pagination fields the
// caller needs into the data envelope.
function paginationFields(result: ApiCallResult): Record<string, unknown> {
  const p = (result.data as Record<string, unknown> | undefined)?.pagination;
  const meta = (p ?? {}) as Record<string, unknown>;
  return { perPage: meta.perPage, nextCursor: meta.nextCursor ?? null, hasMore: meta.hasMore ?? false };
}

// MCP requires structuredContent to be an object. A list route that returns a
// bare array (top level or under `data`) is wrapped under the array property
// its outputSchema declares, e.g. `{ events: [...] }`.
function wrapListBody(key: string, result: ApiCallResult): void {
  if (!result.ok) return;
  if (Array.isArray(result.data)) {
    result.data = { [key]: result.data };
    return;
  }
  const envelope = result.data as { data?: unknown } | undefined;
  if (Array.isArray(envelope?.data)) envelope.data = { [key]: envelope.data };
}

// Settlement currency per region, mirroring the backend's currencyForCountry.
export const REGION_CURRENCY: Record<string, string> = { us: 'USD', mx: 'MXN' };

// Report payloads carry integer cents only; label them with the region's
// currency. The payload is the envelope's `data` when present, else the body.
function addCurrency(result: ApiCallResult, country: string | undefined): void {
  if (!result.ok || !result.data || typeof result.data !== 'object') return;
  const envelope = result.data as { data?: unknown };
  const payload = envelope.data && typeof envelope.data === 'object' ? envelope.data : result.data;
  (payload as Record<string, unknown>).currency = REGION_CURRENCY[country ?? 'ca'] ?? 'CAD';
}

// --- Clubs (#5538) payload mappers ---
// The backend rows carry fields the AI client must never see: payerUserId,
// stripe/checkout internals, birthYear, createdByUserId and responded-by
// account ids. Every club after-mapper is an explicit allowlist.

/** Apply fn to the backend `data` payload (or the bare body) in place. */
function mapPayload(result: ApiCallResult, fn: (payload: unknown) => unknown): void {
  if (!result.ok) return;
  const envelope = result.data as { data?: unknown } | undefined;
  if (envelope && typeof envelope === 'object' && 'data' in envelope) {
    envelope.data = fn(envelope.data);
  } else {
    result.data = fn(result.data);
  }
}

/** Copy the listed keys of an object row; non-objects pass through. */
function pickFields(raw: unknown, keys: readonly string[]): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of keys) if (key in src) out[key] = src[key];
  return out;
}

const CLUB_MEMBER_KEYS = [
  'id',
  'schoolSlug',
  'firstName',
  'lastName',
  'knownAs',
  'role',
  'isMinor',
  'status',
  'relationship',
  'orgSlug',
  'createdAt',
  'updatedAt',
] as const;

function mapClubMember(raw: unknown): unknown {
  return pickFields(raw, CLUB_MEMBER_KEYS);
}

const CLUB_REGISTRATION_KEYS = [
  'id',
  'seasonId',
  'memberId',
  'memberName',
  'status',
  'amountCents',
  'paymentStatus',
  'paymentMethod',
  'paidAt',
  'notes',
  'siblingDiscountCents',
  'aidDiscountCents',
  'instalmentCount',
  'instalmentIntervalDays',
  'createdAt',
  'updatedAt',
] as const;

const CLUB_INSTALMENT_KEYS = [
  'id',
  'registrationId',
  'seq',
  'amountCents',
  'dueDate',
  'status',
  'paymentMethod',
  'paidAt',
  'createdAt',
  'updatedAt',
] as const;

function mapClubRegistration(raw: unknown): unknown {
  const out = pickFields(raw, CLUB_REGISTRATION_KEYS) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  if (Array.isArray(src.instalments)) {
    out.instalments = src.instalments.map((i) => pickFields(i, CLUB_INSTALMENT_KEYS));
  }
  return out;
}

const CLUB_SEASON_KEYS = [
  'id',
  'schoolSlug',
  'name',
  'description',
  'startDate',
  'endDate',
  'priceCents',
  'capacity',
  'enrolledCount',
  'siblingDiscountPercent',
  'isActive',
  'createdAt',
  'updatedAt',
] as const;

function mapClubSeason(raw: unknown): unknown {
  const out = pickFields(raw, CLUB_SEASON_KEYS) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  if (Array.isArray(src.registrations)) out.registrations = src.registrations.map(mapClubRegistration);
  return out;
}

const CLUB_STAFF_KEYS = ['id', 'teamId', 'memberId', 'role', 'memberName', 'createdAt'] as const;

const CLUB_TEAM_KEYS = [
  'id',
  'schoolSlug',
  'seasonId',
  'name',
  'sortOrder',
  'staff',
  'rosterCount',
  'createdAt',
  'updatedAt',
] as const;

function mapClubStaffList(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map((s) => pickFields(s, CLUB_STAFF_KEYS)) : raw;
}

function mapClubTeamSummary(raw: unknown): unknown {
  const out = pickFields(raw, CLUB_TEAM_KEYS) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  if ('staff' in src) out.staff = mapClubStaffList(src.staff);
  return out;
}

const CLUB_ROSTER_KEYS = [
  'id',
  'teamId',
  'seasonId',
  'registrationId',
  'memberId',
  'playerNumber',
  'registrationStatus',
  'memberName',
  'member',
  'createdAt',
] as const;

function mapClubRosterEntry(raw: unknown): unknown {
  const out = pickFields(raw, CLUB_ROSTER_KEYS) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  if ('member' in out) out.member = mapClubMember(out.member);
  return out;
}

function mapClubTeamDetail(raw: unknown): unknown {
  const out = mapClubTeamSummary(raw) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  if (Array.isArray(src.roster)) out.roster = src.roster.map(mapClubRosterEntry);
  return out;
}

const CLUB_FIXTURE_KEYS = [
  'id',
  'schoolSlug',
  'teamId',
  'seasonId',
  'kind',
  'title',
  'fixtureDate',
  'startsAt',
  'endsAt',
  'location',
  'opponent',
  'homeAway',
  'status',
  'notes',
  'createdAt',
  'updatedAt',
] as const;

const CLUB_RSVP_KEYS = ['memberId', 'status', 'note', 'memberName', 'respondedAt'] as const;

function mapClubFixture(raw: unknown): unknown {
  return pickFields(raw, CLUB_FIXTURE_KEYS);
}

function mapClubFixtureDetail(raw: unknown): unknown {
  const out = pickFields(raw, [...CLUB_FIXTURE_KEYS, 'teamName', 'rsvpCounts', 'rsvps']) as Record<
    string,
    unknown
  > | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  const counts = src.rsvpCounts as Record<string, unknown> | null | undefined;
  if (counts && typeof counts === 'object') {
    out.rsvpCounts = pickFields(counts, ['attending', 'declined', 'maybe']);
  }
  if (Array.isArray(src.rsvps)) out.rsvps = src.rsvps.map((r) => pickFields(r, CLUB_RSVP_KEYS));
  return out;
}

const CLUB_RACE_KEYS = [
  'id',
  'schoolSlug',
  'seasonId',
  'name',
  'raceDate',
  'startTime',
  'location',
  'status',
  'registrationOpensAt',
  'registrationClosesAt',
  'waiverRequired',
  'donationUrl',
  'categories',
  'ageGroups',
  'waves',
  'entries',
  'createdAt',
  'updatedAt',
] as const;

const CLUB_RACE_ENTRY_KEYS = [
  'id',
  'raceId',
  'memberId',
  'categoryId',
  'ageGroupId',
  'waveId',
  'bibNumber',
  'status',
  'paymentStatus',
  'paymentMethod',
  'amountCents',
  'paidAt',
  'showNameOnPublicResults',
  'memberName',
  'createdAt',
  'updatedAt',
] as const;

function mapClubRaceEntry(raw: unknown): unknown {
  return pickFields(raw, CLUB_RACE_ENTRY_KEYS);
}

function mapClubRace(raw: unknown): unknown {
  const out = pickFields(raw, CLUB_RACE_KEYS) as Record<string, unknown> | null;
  if (!out || typeof out !== 'object') return out;
  const src = raw as Record<string, unknown>;
  if (Array.isArray(src.entries)) out.entries = src.entries.map(mapClubRaceEntry);
  return out;
}

// Shared snake_case → camelCase body for create/update club fixture; the
// backend zod schema drops undefined keys, so partial updates send only
// the provided fields (update adds status separately).
function clubFixtureBody(args: Args): Record<string, unknown> {
  return {
    kind: args.kind,
    title: args.title,
    fixtureDate: args.fixture_date,
    startsAt: args.starts_at,
    endsAt: args.ends_at,
    location: args.location,
    opponent: args.opponent,
    homeAway: args.home_away,
    notes: args.notes,
  };
}

// --- Announcements (#5108 backend surface) ---
// The backend audience is a discriminated union; the MCP args stay flat —
// `audience` picks the type and the matching arg carries its id.
function announcementAudience(args: Args): Record<string, unknown> {
  switch (args.audience) {
    case 'all_families':
      return { type: 'families' };
    case 'grade_division': {
      if (args.grade === undefined || args.grade === null || args.grade === '') {
        throw new InvalidParamsError('grade is required when audience is grade_division');
      }
      return {
        type: 'grade',
        grade: args.grade,
        ...(args.division ? { division: args.division } : {}),
      };
    }
    case 'event_registrants': {
      if (args.event_id === undefined || args.event_id === null || args.event_id === '') {
        throw new InvalidParamsError('event_id is required when audience is event_registrants');
      }
      return { type: 'event', eventId: args.event_id };
    }
    case 'volunteers':
      return { type: 'volunteer' };
    default:
      throw new InvalidParamsError(`Invalid audience: ${String(args.audience)}`);
  }
}

// Translation items arrive as {language, title, body}; the backend reads
// {lang, title, body} and requires a translated title, not only the text.
function announcementTranslations(raw: unknown): unknown {
  if (!Array.isArray(raw)) return undefined;
  return (raw as Record<string, unknown>[]).map((t) => ({
    lang: t.language,
    title: t.title,
    body: t.body,
  }));
}

function announcementDraftBody(args: Args): Record<string, unknown> {
  return {
    title: args.title,
    body: args.body,
    sourceLang: args.source_lang,
    audience: announcementAudience(args),
    channels: args.channels,
    translations: announcementTranslations(args.translations),
  };
}

// The backend returns the stored announcement row (camelCase). The MCP
// surface renames id → operation_id — the poll key for
// get_operation_status — and drops account ids a client does not need.
function mapAnnouncement(raw: unknown, approvalUrl?: string): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const row = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {
    operation_id: row.id,
    status: row.status,
    requires_approval: row.requiresApproval,
    title: row.title,
    body: row.body,
    source_lang: row.sourceLang,
    audience: row.audience,
    channels: row.channels,
    scheduled_at: row.scheduledAt ?? null,
    sent_at: row.sentAt ?? null,
  };
  if (approvalUrl) out.approval_url = approvalUrl;
  if (Array.isArray(row.translations)) {
    out.translations = row.translations.map((t) => pickFields(t, ['lang', 'title', 'body']));
  }
  return out;
}

// Agent drafts are approved on the school's announcements page in Paxaver.
function announcementApprovalUrl(args: Args, ctx: AppVariables, env: Env): string {
  const slug = (args.school_slug as string | undefined) ?? ctx.schoolSlug;
  return new URL(`/${slug}/announcements`, regionBaseUrl(env, ctx.country)).toString();
}

// --- Publish operations (#5098 backend, #5099 MCP) ---
// The backend publish run records one step per PUBLISH_STEPS entry
// (apps/backend lib/publish-operations.ts). The status read carries the
// raw steps map; the MCP surface reports a per-step ok/error/pending
// summary — step error text stays server-side.
const PUBLISH_STEP_NAMES = ['reports', 'labels', 'cleanup', 'calendar', 'caches'] as const;

function publishProgress(steps: unknown): Record<string, string> {
  const state = (steps && typeof steps === 'object' && !Array.isArray(steps) ? steps : {}) as Record<string, unknown>;
  const progress: Record<string, string> = {};
  for (const name of new Set([...PUBLISH_STEP_NAMES, ...Object.keys(state)])) {
    const step = state[name] as { status?: unknown } | null | undefined;
    progress[name] = step?.status === 'ok' ? 'ok' : step?.status === 'error' ? 'error' : step ? 'unknown' : 'pending';
  }
  return progress;
}

// GET /publish/operations/:id answers the camelCase operation row; the MCP
// surface reports the public snake_case shape. An absent or unrecognized
// status is a tool error — never a guessed state.
function mapPublishOperation(payload: unknown): unknown {
  const p = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<
    string,
    unknown
  >;
  const status = mapOperationStatus(p.status);
  if (!status) {
    throw new ToolRefusedError(
      'UPSTREAM_UNAVAILABLE',
      'The publish operation status could not be read. Try again later.',
    );
  }
  return {
    operation_id: p.operationId,
    school_slug: p.schoolSlug,
    kind: 'publish',
    day: p.day ?? null,
    status,
    progress: publishProgress(p.steps),
    attempts: p.attempts,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
}

const TOOL_SPECS: Record<string, ToolSpec> = {
  // User
  get_my_context: {
    method: 'GET',
    // A child credential cannot read /api/users/me — the backend child
    // allowlist serves only the narrowed /me/context (#3680/#3682).
    path: (_args, ctx) => (ctx.assistantMode === 'child' ? '/api/users/me/context' : '/api/users/me'),
    after: (result, _args, ctx, env) => {
      if (!result.ok) return;
      const raw = (result.data as { data?: Record<string, unknown> })?.data ?? result.data;
      const u = (raw ?? {}) as Record<string, unknown>;
      // Identity fields come from the verified context, not the backend
      // payload: the caller's own sign-in email, account region, and the
      // public server environment (staging/development both read 'dev').
      const identity = {
        email: ctx.email || null,
        region: ctx.country?.toUpperCase() ?? null,
        environment: env.ENVIRONMENT === 'production' ? 'production' : 'dev',
      };
      // ponytail: filter PII — only return fields declared in the outputSchema.
      // The backend payload carries personal and account fields that must never
      // reach the AI client. Upgrade path: generate the filter from the
      // outputSchema definition automatically.
      const filtered: Record<string, unknown> =
        ctx.assistantMode === 'child'
          ? {
              // The narrowed /me/context carries ids only — no names, no
              // parent email, no roles. A child can never pay through the
              // assistant, so the wallet-spend answer is always false.
              firstName: null,
              schoolSlug: u.schoolSlug ?? ctx.schoolSlug ?? null,
              schoolName: null,
              students: (Array.isArray(u.studentIds) ? u.studentIds : (ctx.studentIds ?? [])).map((id) => ({
                id,
                firstName: null,
                schoolSlug: u.schoolSlug ?? ctx.schoolSlug ?? null,
              })),
              roles: Array.isArray(u.permissions) ? u.permissions : [],
              // The child's context carries no email — identity.email is
              // already null for a child credential.
              ...identity,
              assistantMode: 'child',
              assistantWalletSpend: false,
            }
          : {
              // firstName is absent when the backend has no profile row;
              // null keeps the key present for the declared required list.
              firstName: u.firstName ?? null,
              schoolSlug: u.schoolSlug ?? null,
              schoolName: u.schoolName ?? null,
              students: Array.isArray(u.students)
                ? (u.students as Record<string, unknown>[]).map((s) => ({
                    id: s.id,
                    firstName: s.firstName,
                    schoolSlug: s.schoolSlug,
                  }))
                : [],
              roles: u.roles,
              ...identity,
              assistantMode: 'parent',
              // The account's "assistants may pay from my wallet" switch
              // (#3679). Absent on an older backend reads as ON — the
              // shipped default keeps the pre-setting behaviour.
              assistantWalletSpend: u.assistantWalletSpend == null ? true : Boolean(u.assistantWalletSpend),
            };
      if (ctx.subscription) {
        filtered.subscription = ctx.subscription;
      }
      // Replace the data envelope so the dispatcher sends only filtered fields.
      if (result.data && typeof result.data === 'object' && 'data' in (result.data as Record<string, unknown>)) {
        (result.data as Record<string, unknown>).data = filtered;
      } else {
        result.data = filtered;
      }
    },
  },

  // Wallet
  get_my_wallet_balance: {
    method: 'GET',
    path: '/api/wallet/balance',
    after: (result, _args, ctx, env) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: Record<string, unknown> } | undefined;
      if (envelope?.data && typeof envelope.data === 'object') {
        envelope.data.topUpUrl = walletTopUpUrl(env, ctx);
        // The backend sends the formatted amount as `balance`; the declared
        // output field is `balanceFormatted` (#5073).
        envelope.data.balanceFormatted = envelope.data.balance ?? null;
      }
    },
  },
  // The backend returns `data.transactions` plus a `pagination` sibling.
  // Field allowlist: only user-facing wallet-history fields pass through —
  // internal ids and raw backend extras never reach the AI client.
  list_my_wallet_transactions: {
    method: 'GET',
    path: '/api/wallet/transactions',
    // Backend precedence: an explicit schoolSlug scopes to one school even
    // when all=1 is set — mirror it: all_schools suppresses only the
    // context-derived default, never a caller-supplied school_slug.
    query: (args, ctx) => {
      const all = args.all_schools === true;
      return {
        schoolSlug: (args.school_slug as string | undefined) ?? (all ? undefined : ctx.schoolSlug || undefined),
        type: args.type as string | undefined,
        status: args.status as string | undefined,
        start: args.start as string | undefined,
        end: args.end as string | undefined,
        studentId: args.student_id as string | undefined,
        perPage: args.per_page !== undefined ? String(args.per_page) : undefined,
        cursor: args.cursor as string | undefined,
        all: all ? '1' : undefined,
      };
    },
    after: (result, _args, ctx, env) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: { transactions?: unknown[] } } | undefined;
      const rows = envelope?.data?.transactions;
      if (!envelope?.data || !Array.isArray(rows)) return;
      envelope.data.transactions = rows.map((tx) => {
        const t = tx as Record<string, unknown>;
        return {
          id: t.id,
          type: t.type,
          amountCents: t.amountCents,
          balanceBeforeCents: t.balanceBeforeCents,
          balanceAfterCents: t.balanceAfterCents,
          description: t.description,
          paymentMethod: t.paymentMethod,
          status: t.status,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
          schoolSlug: t.schoolSlug,
          schoolName: t.schoolName,
          currency: t.currency,
        };
      });
      Object.assign(envelope.data, paginationFields(result), { topUpUrl: walletTopUpUrl(env, ctx) });
    },
  },
  // The pending-approvals queue the /<slug>/financial page renders — the
  // same backend route and pending-only rows. Approving stays a human
  // action in the Paxaver app (dual Treasurer + Coordinator sign-off), so
  // this tool only lists and hands back the deep link. Field allowlist:
  // internal user ids never reach the client.
  list_pending_approvals: {
    method: 'GET',
    path: (args, ctx) => {
      const slug = validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'school_slug');
      return `/api/wallet/schools/${slug}/wallet/approvals`;
    },
    after: (result, args, ctx, env) => {
      if (!result.ok) return;
      wrapListBody('approvals', result);
      const envelope = result.data as { data?: unknown } | undefined;
      const data = envelope?.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      const rows = (data as Record<string, unknown>).approvals;
      if (!Array.isArray(rows)) return;
      (data as Record<string, unknown>).approvals = rows.map((a) => {
        const r = a as Record<string, unknown>;
        const items = Array.isArray(r.items) ? r.items : [];
        return {
          id: r.id,
          transactionType: r.transactionType,
          amountCents: r.amountCents,
          description: r.description ?? null,
          status: r.status,
          requestedAt: r.requestedAt,
          requesterName: r.requesterName,
          targetName: r.targetName,
          requesterIsCaller: r.requesterIsCaller,
          targetIsCaller: r.targetIsCaller,
          callerIsItemTarget: r.callerIsItemTarget,
          itemCount: r.itemCount,
          items: items.map((i) => {
            const it = i as Record<string, unknown>;
            return { amountCents: it.amountCents, note: it.note ?? null, targetName: it.targetName };
          }),
          treasurerConfirmed: r.treasurerConfirmed,
          coordinatorConfirmed: r.coordinatorConfirmed,
          treasurerConfirmerName: r.treasurerConfirmerName ?? null,
          coordinatorConfirmerName: r.coordinatorConfirmerName ?? null,
        };
      });
      const slug = (args.school_slug as string | undefined) ?? ctx.schoolSlug;
      if (slug) {
        (data as Record<string, unknown>).approveUrl = new URL(
          `/${slug}/financial#cash-approvals-section`,
          regionBaseUrl(env, ctx.country),
        ).toString();
      }
    },
  },

  // Confirmation status read (#5341): the backend answers pending,
  // confirmed, cancelled or expired for the caller's own row, and the same
  // not-found for unknown, used, expired-past or foreign ids.
  get_confirmation_status: {
    method: 'GET',
    path: '/api/confirmations/:confirmation_id',
    required: ['confirmation_id'],
    query: (args) => ({ schoolSlug: args.school_slug as string | undefined }),
  },

  // Order
  list_my_lunch_orders: {
    method: 'GET',
    path: '/api/lunch/orders',
    query: (args) => ({
      studentId: args.student_id as string | undefined,
      start: (args.menu_date as string | undefined) ?? (args.month ? `${args.month}-01` : undefined),
      end: (args.menu_date as string | undefined) ?? (args.month ? lastDayOfMonth(String(args.month)) : undefined),
    }),
    after: (result) => wrapListBody('orders', result),
  },
  // Suggestions only: the usual items and remembered choices (last 90 days).
  get_quick_picks: {
    method: 'GET',
    path: '/api/lunch/orders/quick-picks',
    query: (args, ctx) => {
      const studentId = defaultStudentId(args, ctx);
      // Default window: today (UTC) through the next 13 days.
      const startDate =
        args.start_date === undefined ? new Date().toISOString().slice(0, 10) : isoDay(args.start_date, 'start_date');
      const endDate = args.end_date === undefined ? addDays(startDate, 13) : isoDay(args.end_date, 'end_date');
      if (endDate < startDate) throw new InvalidParamsError('end_date must not be before start_date');
      return {
        studentId: studentId === undefined ? undefined : String(studentId),
        schoolSlug:
          (args.school_slug as string | undefined) ??
          (studentId === undefined ? undefined : ctx.studentSchools?.[String(studentId)]) ??
          ctx.schoolSlug,
        startDate,
        endDate,
      };
    },
  },
  get_lunch_menu: {
    method: 'GET',
    // /menu/daily only reads `date` — a month query must hit the calendar
    // endpoint (year + month params) or it silently returns one day.
    path: (args, ctx) => {
      const slug = validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'schoolSlug');
      return args.month && !args.date ? `/api/schools/${slug}/menu/daily/calendar` : `/api/schools/${slug}/menu/daily`;
    },
    query: (args) => {
      if (args.month && !args.date) {
        const [year, month] = String(args.month).split('-');
        return { year, month };
      }
      return { date: args.date as string | undefined };
    },
  },
  // Backend draftCreateSchema takes camelCase keys.
  create_lunch_order_draft: {
    method: 'POST',
    path: '/api/lunch/orders/draft',
    required: ['menu_date', 'items'],
    body: (args, ctx) => {
      const studentId = defaultStudentId(args, ctx);
      const studentSchool = studentId !== undefined ? ctx.studentSchools?.[String(studentId)] : undefined;
      // student_id may be defaulted here, after validateOwnership checked
      // only the raw args — apply the same student↔school check to the
      // resolved pair so an omitted student_id cannot forward a student
      // enrolled at another school under this school_slug.
      if (
        !ctx.isPlatformAdmin &&
        args.school_slug !== undefined &&
        studentSchool &&
        studentSchool !== String(args.school_slug)
      ) {
        throw new ToolRefusedError('FORBIDDEN', 'student does not belong to school_slug');
      }
      return {
        studentId,
        schoolSlug: (args.school_slug as string | undefined) ?? studentSchool ?? ctx.schoolSlug,
        menuDate: args.menu_date,
        items: mapDraftItems(args.items),
      };
    },
  },
  // Backend reads tipCents — a snake_case key would silently drop the tip.
  // walletOnly: MCP must never surface a card payment link; an
  // insufficient balance rejects instead of splitting to Stripe.
  pay_lunch_order_draft: {
    method: 'POST',
    path: '/api/lunch/orders/:order_id/finalize',
    required: ['order_id'],
    body: (args) => ({ tipCents: args.tip_cents, walletOnly: true }),
  },
  update_lunch_order_draft: {
    method: 'PATCH',
    path: '/api/lunch/orders/:order_id',
    required: ['order_id'],
    body: (args) => ({ items: mapDraftItems(args.items), menuDate: args.menu_date }),
  },
  discard_lunch_order_draft: {
    method: 'DELETE',
    path: '/api/lunch/orders/:order_id',
    required: ['order_id'],
  },
  cancel_my_lunch_order: {
    method: 'POST',
    path: '/api/lunch/orders/:order_id/cancel',
    required: ['order_id'],
  },
  // Wallet-only change of a finalized order: the backend reprices the
  // complete replacement list and settles the signed delta against the
  // wallet. walletOnly refuses the card split before any checkout side
  // effect; a nonzero delta still needs the backend's confirmation flow
  // before money moves.
  change_lunch_order: {
    method: 'POST',
    path: '/api/lunch/orders/:order_id/change',
    required: ['order_id', 'items'],
    body: (args) => ({ items: mapChangeItems(args.items), walletOnly: true }),
  },

  // Event
  list_school_events: {
    method: 'GET',
    path: '/api/events',
    after: (result, args) => {
      // GET /api/events ignores date params — the range filter promised by
      // the tool schema is applied here on the returned eventDate values.
      const start = args.start_date as string | undefined;
      const end = args.end_date as string | undefined;
      if (result.ok && (start || end)) {
        const data = result.data as Record<string, unknown> | unknown[] | undefined;
        const list = Array.isArray(data) ? data : ((data as Record<string, unknown>)?.data as unknown[]);
        if (Array.isArray(list)) {
          const filtered = list.filter((e) => {
            const d = (e as Record<string, unknown>).eventDate as string | undefined;
            return d !== undefined && (!start || d >= start) && (!end || d <= end);
          });
          if (Array.isArray(data)) result.data = filtered;
          else if (data && typeof data === 'object') (data as Record<string, unknown>).data = filtered;
        }
      }
      wrapListBody('events', result);
    },
  },
  // The detail route returns the event plus its volunteer shifts and the
  // caller's signups. The path carries no school segment, so the selected
  // school goes to the backend as the schoolSlug query parameter.
  get_school_event: {
    method: 'GET',
    path: '/api/events/:event_id/detail',
    required: ['event_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  // Staff attendee list. The backend returns contact fields (email, userId)
  // and charge amounts — check-in needs none of them, so only the fields the
  // output schema declares pass through.
  list_event_attendees: {
    method: 'GET',
    path: '/api/events/:event_id/tickets',
    required: ['event_id'],
    query: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      perPage: args.per_page !== undefined ? String(args.per_page) : undefined,
      offset: args.offset !== undefined ? String(args.offset) : undefined,
    }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: unknown };
      const rows = Array.isArray(envelope?.data) ? (envelope.data as Record<string, unknown>[]) : [];
      envelope.data = {
        attendees: rows.map((t) => ({
          id: t.id,
          eventId: t.eventId,
          firstName: t.firstName,
          lastName: t.lastName,
          quantity: t.quantity,
          status: t.status,
          checkedInAt: t.checkedInAt ?? null,
        })),
        ...paginationFields(result),
      };
    },
  },
  // eventCreateSchema is camelCase; schoolSlug defaults to the
  // active school and must match the authenticated school context.
  create_school_event: {
    method: 'POST',
    path: '/api/events',
    required: ['name', 'event_date'],
    body: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      name: args.name,
      description: args.description,
      eventDate: args.event_date,
      startsAt: args.starts_at,
      endsAt: args.ends_at,
      location: args.location,
      maxCapacity: args.max_capacity,
      ticketPriceCents: args.ticket_price_cents,
    }),
  },
  // Unlike the create route, PATCH /api/events/:id reads snake_case
  // keys via an explicit allowedFields map. Send only the schema fields.
  update_school_event: {
    method: 'PATCH',
    path: '/api/events/:event_id',
    required: ['event_id'],
    body: (args) => ({
      name: args.name,
      description: args.description,
      event_date: args.event_date,
      starts_at: args.starts_at,
      ends_at: args.ends_at,
      location: args.location,
      max_capacity: args.max_capacity,
      ticket_price_cents: args.ticket_price_cents,
      status: args.status,
    }),
  },
  cancel_school_event: {
    method: 'POST',
    path: '/api/events/:event_id/cancel',
    required: ['event_id'],
  },
  check_in_event_ticket: {
    method: 'POST',
    path: '/api/events/tickets/:ticket_id/check-in',
    required: ['ticket_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  // /register is the MCP-facing endpoint: it charges the wallet for paid
  // events and fails on insufficient funds. /tickets only creates a
  // 'reserved' ticket without collecting payment.
  register_for_event: {
    method: 'POST',
    path: '/api/events/:event_id/register',
    required: ['event_id'],
    // The register route resolves the school tenant from body school_slug;
    // passing it pins the charge to the caller's verified active school.
    body: (args, ctx) => ({
      quantity: args.quantity,
      school_slug: (args.school_slug as string | undefined) ?? (ctx.schoolSlug || undefined),
    }),
  },
  // Backend volunteerSignupSchema reads shiftId.
  sign_up_for_volunteer_shift: {
    method: 'POST',
    path: '/api/volunteers/signups',
    required: ['shift_id'],
    body: (args) => ({ shiftId: args.shift_id }),
  },
  // Backend reads month (YYYY-MM) and defaults to the current month.
  // The backend falls back to the current month for a malformed value, so
  // reject it here instead of answering for the wrong month.
  get_my_calendar: {
    method: 'GET',
    path: '/api/users/me/calendar',
    query: (args) => {
      if (args.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(args.month))) {
        throw new InvalidParamsError('month must be YYYY-MM');
      }
      return { month: args.month as string | undefined };
    },
  },
  // Backend reads limit (1-100, default 20) and returns a bare array. The
  // inputSchema bounds are not enforced at runtime, so range-check here —
  // the backend clamps only the upper bound and would pass a negative
  // limit through to SQL.
  list_my_notifications: {
    method: 'GET',
    path: '/api/notifications',
    query: (args) => {
      const limit = args.limit;
      if (limit === undefined) return {};
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new InvalidParamsError('limit must be an integer between 1 and 100');
      }
      return { limit: String(limit) };
    },
    after: (result) => wrapListBody('notifications', result),
  },
  list_my_event_registrations: {
    method: 'GET',
    path: '/api/events/tickets/mine',
    after: (result) => wrapListBody('tickets', result),
  },
  cancel_my_event_registration: {
    method: 'POST',
    path: '/api/events/tickets/:ticket_id/cancel',
    required: ['ticket_id'],
  },
  list_my_volunteer_signups: {
    method: 'GET',
    path: '/api/volunteers/my-signups',
    after: (result) => wrapListBody('signups', result),
  },
  cancel_my_volunteer_signup: {
    method: 'POST',
    path: '/api/volunteers/signups/:signup_id/cancel',
    required: ['signup_id'],
  },
  // volunteerShiftCreateSchema is camelCase and requires schoolSlug, which
  // must match the authenticated school context — the query pins it.
  create_volunteer_shift: {
    method: 'POST',
    path: '/api/volunteers/shifts',
    required: ['title', 'shift_date', 'start_time', 'end_time'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      eventId: args.event_id,
      title: args.title,
      description: args.description,
      shiftDate: args.shift_date,
      startTime: args.start_time,
      endTime: args.end_time,
      slots: args.slots,
    }),
  },

  // Volunteer coordination (#5113). The school roster and request routes
  // paginate with perPage/offset and return the page under `data` plus a
  // `pagination` sibling, like the attendee list. volunteerName is the
  // coordinator-visible roster name; userId, userTenantId and notes never
  // pass through — same rule as list_event_attendees.
  list_shift_signups: {
    method: 'GET',
    path: '/api/volunteers/signups',
    query: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      perPage: args.per_page !== undefined ? String(args.per_page) : undefined,
      offset: args.offset !== undefined ? String(args.offset) : undefined,
    }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: unknown };
      const rows = Array.isArray(envelope?.data) ? (envelope.data as Record<string, unknown>[]) : [];
      envelope.data = {
        signups: rows.map((r) => ({
          id: r.id,
          shiftId: r.shiftId,
          shiftTitle: r.shiftTitle,
          shiftDate: r.shiftDate,
          startTime: r.startTime,
          endTime: r.endTime,
          volunteerName: r.volunteerName,
          status: r.status,
          checkedInAt: r.checkedInAt ?? null,
        })),
        ...paginationFields(result),
      };
    },
  },
  // The check-in route resolves the school from the schoolSlug query (or
  // the caller's active school) and rejects a signup of another school.
  check_in_volunteer: {
    method: 'POST',
    path: '/api/volunteers/signups/:signup_id/check-in',
    required: ['signup_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  list_volunteer_requests: {
    method: 'GET',
    path: '/api/volunteers/requests',
    query: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      perPage: args.per_page !== undefined ? String(args.per_page) : undefined,
      offset: args.offset !== undefined ? String(args.offset) : undefined,
    }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: unknown };
      const rows = Array.isArray(envelope?.data) ? (envelope.data as Record<string, unknown>[]) : [];
      envelope.data = {
        requests: rows.map((r) => ({
          id: r.id,
          eventId: r.eventId,
          eventName: r.eventName,
          status: r.status,
          createdAt: r.createdAt,
          volunteerName: r.volunteerName,
        })),
        ...paginationFields(result),
      };
    },
  },
  // The status route takes {status: 'approved' | 'rejected'} in the body
  // and resolves the school from the schoolSlug query.
  decide_volunteer_request: {
    method: 'POST',
    path: '/api/volunteers/requests/:volunteer_request_id/status',
    required: ['volunteer_request_id', 'status'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({ status: args.status }),
  },

  // Event contributions (#4623). The parent view and the staff roster are
  // separate backend routes; every route resolves the school from the
  // schoolSlug query (or the caller's active school) and rejects an event
  // that belongs to another school.
  list_event_contributions: {
    method: 'GET',
    path: '/api/events/:event_id/contributions',
    required: ['event_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  // Staff roster: the backend attaches every active pledge (with the
  // pledger's name) to each item. userId is an internal id no MCP workflow
  // needs, so only the declared fields pass through — same rule as
  // list_event_attendees.
  list_event_contribution_roster: {
    method: 'GET',
    path: '/api/events/:event_id/contributions/manage',
    required: ['event_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: { items?: Record<string, unknown>[] } } | undefined;
      const items = envelope?.data?.items;
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!Array.isArray(item.pledges)) continue;
        item.pledges = (item.pledges as Record<string, unknown>[]).map((p) => ({
          id: p.id,
          itemId: p.itemId,
          quantity: p.quantity,
          note: p.note,
          status: p.status,
          pledgerName: p.pledgerName,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
        }));
      }
    },
  },
  // contributionPledgeSchema is {quantity, note?} — both already match the
  // MCP arg names, so the body passes through.
  pledge_event_contribution: {
    method: 'POST',
    path: '/api/events/:event_id/contributions/:item_id/pledges',
    required: ['event_id', 'item_id', 'quantity'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({ quantity: args.quantity, note: args.note }),
  },
  // The owner may cancel from any school context; a non-owner manager acts
  // at the pledge's school only — the schoolSlug query pins that school.
  cancel_my_contribution: {
    method: 'POST',
    path: '/api/events/:event_id/contributions/pledges/:pledge_id/cancel',
    required: ['event_id', 'pledge_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  // contributionItemCreateSchema/UpdateSchema and the booth schemas are
  // camelCase; undefined fields drop out of the JSON body, and explicit
  // nulls forward (the update schemas accept null to clear a field).
  create_event_contribution_item: {
    method: 'POST',
    path: '/api/events/:event_id/contributions/items',
    required: ['event_id', 'name'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({
      boothId: args.booth_id,
      name: args.name,
      description: args.description,
      unit: args.unit,
      quantityNeeded: args.quantity_needed,
      sortOrder: args.sort_order,
    }),
  },
  update_event_contribution_item: {
    method: 'PATCH',
    path: '/api/events/:event_id/contributions/items/:item_id',
    required: ['event_id', 'item_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({
      boothId: args.booth_id,
      name: args.name,
      description: args.description,
      unit: args.unit,
      quantityNeeded: args.quantity_needed,
      sortOrder: args.sort_order,
      status: args.status,
    }),
  },
  create_event_contribution_booth: {
    method: 'POST',
    path: '/api/events/:event_id/contributions/booths',
    required: ['event_id', 'name'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({ name: args.name, sortOrder: args.sort_order }),
  },
  update_event_contribution_booth: {
    method: 'PATCH',
    path: '/api/events/:event_id/contributions/booths/:booth_id',
    required: ['event_id', 'booth_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({ name: args.name, sortOrder: args.sort_order, status: args.status }),
  },

  // Sports days (#4618 phase 1 backend). GET /api/sports/meets returns a
  // bare data array; wrap it under `meets` so the result matches the
  // declared object outputSchema. Staff see draft meets, everyone else
  // sees published meets only — the backend scopes the list.
  list_sports_meets: {
    method: 'GET',
    path: '/api/sports/meets',
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    after: (result) => wrapListBody('meets', result),
  },
  // The board route is role-scoped backend-side: staff see every result
  // with real names, members see consent-filtered names, guardians see
  // their own children plus team aggregates. Forward the payload as is.
  get_sports_results: {
    method: 'GET',
    path: '/api/sports/meets/:meet_id/board',
    required: ['meet_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },

  // Programs
  // Both program list routes return the rows as a bare data array; wrap it
  // so the tool result matches the declared object outputSchema.
  list_school_programs: {
    method: 'GET',
    path: '/api/programs',
    query: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      type: args.program_type as string | undefined,
    }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: unknown };
      if (Array.isArray(envelope?.data)) envelope.data = { programs: envelope.data };
    },
  },
  // programRegistrationSchema is camelCase; the backend resolves the school
  // from the schoolSlug query (or the caller's active school profile).
  // Wallet-only: no paymentMethod is sent, so the backend debits the wallet
  // of a priced program. A card checkout is never offered through MCP.
  register_for_program: {
    method: 'POST',
    path: '/api/programs/registrations',
    required: ['program_id', 'student_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({
      programId: args.program_id,
      studentId: args.student_id,
      notes: args.notes,
    }),
  },
  list_program_registrations: {
    method: 'GET',
    path: '/api/programs/registrations',
    query: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      programId: args.program_id as string | undefined,
    }),
    after: (result) => {
      if (!result.ok) return;
      const envelope = result.data as { data?: unknown };
      if (Array.isArray(envelope?.data)) envelope.data = { registrations: envelope.data };
    },
  },
  cancel_program_registration: {
    method: 'POST',
    path: '/api/programs/registrations/:registration_id/cancel',
    required: ['registration_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },
  admit_program_registration: {
    method: 'POST',
    path: '/api/programs/registrations/:registration_id/admit',
    required: ['registration_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
  },

  // Fundraising
  // GET /api/fundraising lists the school's active, unexpired campaigns.
  // Field allowlist: markupPercent is stored but never applied (#4626
  // owner decision), so it must not reach the client. percent mirrors the
  // backend progress rule - null without a positive goal, can pass 100.
  list_fundraising_campaigns: {
    method: 'GET',
    path: '/api/fundraising',
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    after: (result) => {
      if (!result.ok) return;
      const mapCampaigns = (rows: Record<string, unknown>[]) =>
        rows.map((c) => {
          const goalCents = (c.goalCents as number | null) ?? null;
          const raisedCents = (c.raisedCents as number) ?? 0;
          return {
            id: c.id,
            name: c.name,
            description: c.description ?? null,
            goalCents,
            raisedCents,
            percent: goalCents && goalCents > 0 ? Math.round((raisedCents / goalCents) * 100) : null,
            startDate: c.startDate ?? null,
            endDate: c.endDate ?? null,
          };
        });
      if (Array.isArray(result.data)) {
        result.data = { campaigns: mapCampaigns(result.data as Record<string, unknown>[]) };
        return;
      }
      const envelope = result.data as { data?: unknown } | undefined;
      if (Array.isArray(envelope?.data))
        envelope.data = { campaigns: mapCampaigns(envelope.data as Record<string, unknown>[]) };
    },
  },
  // POST /api/donations debits the wallet at the caller's active school.
  // The body is snake_case and the campaign is required — the backend also
  // accepts untagged donations, but an agent donation always counts toward
  // a campaign. school_slug pins the debit to the verified active school.
  donate_to_campaign: {
    method: 'POST',
    path: '/api/donations',
    required: ['campaign_id', 'amount_cents'],
    body: (args, ctx) => {
      const amount = args.amount_cents;
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 100) {
        throw new InvalidParamsError('amount_cents must be a whole number of at least 100 cents');
      }
      return {
        school_slug: ctx.schoolSlug || undefined,
        campaign_id: args.campaign_id,
        amount_cents: amount,
      };
    },
  },
  // Campaign writes take the REST fields in camelCase (#5115: no markup).
  // The school goes in the query string as the list does — an explicit
  // school_slug names the school the role gate already checked; the dates
  // must be real YYYY-MM-DD days before they go out.
  create_campaign: {
    method: 'POST',
    path: '/api/fundraising',
    required: ['name'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({
      name: args.name,
      description: args.description,
      goalCents: args.goal_cents,
      startDate: optionalIsoDay(args.start_date, 'start_date'),
      endDate: optionalIsoDay(args.end_date, 'end_date'),
    }),
  },
  // Only the fields the caller sent reach the wire: JSON drops undefined, so
  // an omitted field keeps its stored value and a null clears it.
  update_campaign: {
    method: 'PATCH',
    path: '/api/fundraising/:campaign_id',
    required: ['campaign_id'],
    query: (args, ctx) => ({ schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug }),
    body: (args) => ({
      name: args.name,
      description: args.description,
      goalCents: args.goal_cents,
      startDate: optionalIsoDay(args.start_date, 'start_date'),
      endDate: optionalIsoDay(args.end_date, 'end_date'),
      isActive: args.is_active,
    }),
  },

  // Reports (admin). Money stays integer cents; `currency` comes from the
  // user's region, the same mapping as the backend's currencyForCountry.
  get_reconciliation_summary: {
    method: 'GET',
    path: (args, ctx) =>
      `/api/schools/${validatePathId(args.school_slug || ctx.schoolSlug, 'school_slug')}/reconciliation`,
    query: (args) => (args.month ? { month: String(args.month) } : {}),
    after: (result, _args, ctx) => addCurrency(result, ctx.country),
  },
  get_sales_stats: {
    method: 'GET',
    path: (args, ctx) =>
      `/api/schools/${validatePathId(args.school_slug || ctx.schoolSlug, 'school_slug')}/sales-stats`,
    query: (args) => (args.date ? { date: String(args.date) } : {}),
    after: (result, _args, ctx) => addCurrency(result, ctx.country),
  },
  // Meal counts reads the backend's JSON export; `date` is required there.
  // The route answers a bare array of rows, so the after hook wraps them
  // under `items` and stamps the reported day to match the declared
  // object outputSchema. The role-gated schoolSlug query is injected by
  // handleTool, like the other report tools.
  get_meal_counts: {
    method: 'GET',
    path: '/api/exports/meal-counts',
    required: ['date'],
    query: (args) => ({ date: String(args.date) }),
    after: (result, args) => {
      wrapListBody('items', result);
      if (!result.ok || !result.data || typeof result.data !== 'object') return;
      const body = result.data as Record<string, unknown>;
      const inner =
        body.data && typeof body.data === 'object' && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : body;
      inner.date = String(args.date);
    },
  },

  // Restaurant
  list_school_restaurants: {
    method: 'GET',
    path: (args, ctx) =>
      `/api/schools/${validatePathId(args.school_slug || ctx.schoolSlug, 'school_slug')}/restaurants`,
    after: (result) => {
      if (!result.ok) return;
      const withId = (rows: unknown[]) =>
        (rows as Record<string, unknown>[]).map((r) => ({ ...r, id: r.restaurantId }));
      if (Array.isArray(result.data)) result.data = withId(result.data);
      else {
        const envelope = result.data as { data?: unknown } | undefined;
        if (Array.isArray(envelope?.data)) envelope.data = withId(envelope.data);
      }
      wrapListBody('restaurants', result);
    },
  },
  // restaurantCreateSchema is camelCase and requires schoolSlug.
  create_school_restaurant: {
    method: 'POST',
    path: (args, ctx) => `/api/schools/${validatePathId(args.school_slug ?? ctx.schoolSlug, 'schoolSlug')}/restaurants`,
    required: ['name'],
    body: (args, ctx) => ({
      schoolSlug: (args.school_slug as string | undefined) ?? ctx.schoolSlug,
      name: args.name,
      description: args.description,
      taxPercent: args.tax_percent,
    }),
  },

  // Announcements (#5108): the backend stores the draft under
  // /api/schools/:slug/announcements and returns the row. An agent draft
  // always carries requires_approval — a coordinator approves it in
  // Paxaver, and only that approval can send. No send or schedule route
  // exists on the MCP side (#5110).
  draft_announcement: {
    method: 'POST',
    path: (args, ctx) =>
      `/api/schools/${validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'school_slug')}/announcements`,
    required: ['title', 'body', 'audience'],
    body: announcementDraftBody,
    after: (result, args, ctx, env) => {
      mapPayload(result, (payload) => mapAnnouncement(payload, announcementApprovalUrl(args, ctx, env)));
    },
  },
  get_operation_status: {
    method: 'GET',
    path: (args, ctx) =>
      `/api/schools/${validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'school_slug')}/announcements/${validatePathId(args.operation_id, 'operation_id')}`,
    required: ['operation_id'],
    after: (result) => mapPayload(result, (payload) => mapAnnouncement(payload)),
  },

  // Publish (#5099): POST starts the run — synchronous on the backend, so
  // the response carries operationId/operationStatus and the dispatcher
  // adds the public `operation` block. A 'running' status means the cron
  // resumes the run; get_publish_status follows it.
  publish_school_menu: {
    method: 'POST',
    path: (args, ctx) =>
      `/api/schools/${validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'school_slug')}/publish`,
  },
  get_publish_status: {
    method: 'GET',
    path: (args, ctx) =>
      `/api/schools/${validatePathId((args.school_slug as string | undefined) ?? ctx.schoolSlug, 'school_slug')}/publish/operations/${validatePathId(args.operation_id, 'operation_id')}`,
    required: ['operation_id'],
    after: (result) => mapPayload(result, mapPublishOperation),
  },

  // Menu
  list_restaurant_menu_items: {
    method: 'GET',
    path: '/api/restaurants/:restaurant_id/items',
    after: (result) => wrapListBody('items', result),
  },
  // menuItemCreateSchema is camelCase; ingredients is string[].
  create_restaurant_menu_item: {
    method: 'POST',
    path: '/api/restaurants/:restaurant_id/items',
    required: ['restaurant_id', 'name'],
    body: (args) => ({
      name: args.name,
      description: args.description,
      costCents: args.cost_cents,
      priceCents: args.price_cents,
      ingredients: args.ingredients,
      calories: args.calories,
    }),
  },
  // menuItemUpdateSchema is camelCase. There is no per-item
  // "orderable" flag — availability lives on the daily-menu
  // assignment — so is_available is intentionally not forwarded.
  update_restaurant_menu_item: {
    method: 'PATCH',
    path: '/api/restaurants/:restaurant_id/items/:menu_item_id',
    required: ['restaurant_id', 'menu_item_id'],
    body: (args) => ({
      name: args.name,
      description: args.description,
      costCents: args.cost_cents,
      priceCents: args.price_cents,
      ingredients: args.ingredients,
      calories: args.calories,
      isActive: args.is_active,
    }),
  },
  archive_restaurant_menu_item: {
    method: 'DELETE',
    path: '/api/restaurants/:restaurant_id/items/:menu_item_id',
    required: ['restaurant_id', 'menu_item_id'],
  },
  // dailyMenuAssignSchema is camelCase.
  schedule_lunch_menu_item: {
    method: 'POST',
    path: (args, ctx) => `/api/schools/${validatePathId(args.school_slug ?? ctx.schoolSlug, 'schoolSlug')}/menu/daily`,
    required: ['restaurant_id', 'menu_item_id', 'menu_date'],
    body: (args) => ({
      restaurantId: args.restaurant_id,
      menuItemId: args.menu_item_id,
      menuDate: args.menu_date,
      availableQty: args.available_qty,
    }),
  },
  // dailyMenuPatternSchema is camelCase; `replace` is deliberately not
  // exposed — it deletes rows, and no MCP caller asked for that (#5112).
  // The anchors shape is checked here so a malformed call fails with
  // -32602 naming the field instead of a generic -32603.
  schedule_menu_pattern: {
    method: 'POST',
    path: (args, ctx) =>
      `/api/schools/${validatePathId(args.school_slug ?? ctx.schoolSlug, 'schoolSlug')}/menu/daily/pattern`,
    required: ['window', 'end_date', 'anchors'],
    body: (args) => {
      const anchors = args.anchors;
      if (!Array.isArray(anchors)) throw new InvalidParamsError('anchors must be an array');
      return {
        window: args.window,
        endDate: args.end_date,
        anchors: anchors.map((anchor) => {
          const items = (anchor as Record<string, unknown> | null)?.items;
          if (!Array.isArray(items)) throw new InvalidParamsError('anchors[].items must be an array');
          return {
            date: (anchor as Record<string, unknown>).date,
            items: items.map((item) => {
              if (item === null || typeof item !== 'object' || Array.isArray(item)) {
                throw new InvalidParamsError('anchors[].items[] must be objects');
              }
              const entry = item as Record<string, unknown>;
              return {
                restaurantId: entry.restaurant_id,
                menuItemId: entry.menu_item_id,
                availableQty: entry.available_qty,
                notes: entry.notes,
                orderDeadlineUtc: entry.order_deadline_utc,
              };
            }),
          };
        }),
      };
    },
  },

  // --- Clubs (#5538, S11 of #5447) ---
  // org_slug names the club organization; the backend is the membership
  // authority on every /api/orgs route. Each after-mapper is a field
  // allowlist: payer ids, stripe/checkout internals, birth years and
  // creator account ids never reach the AI client.
  list_my_club_memberships: {
    method: 'GET',
    path: '/api/users/me/org-members',
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { members: p.map(mapClubMember) } : p)),
  },
  list_club_seasons: {
    method: 'GET',
    path: '/api/orgs/:org_slug/seasons',
    required: ['org_slug'],
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { seasons: p.map(mapClubSeason) } : p)),
  },
  list_club_season_registrations: {
    method: 'GET',
    path: '/api/orgs/:org_slug/seasons/:season_id/registrations',
    required: ['org_slug', 'season_id'],
    after: (result) =>
      mapPayload(result, (p) => (Array.isArray(p) ? { registrations: p.map(mapClubRegistration) } : p)),
  },
  list_club_teams: {
    method: 'GET',
    path: '/api/orgs/:org_slug/seasons/:season_id/teams',
    required: ['org_slug', 'season_id'],
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { teams: p.map(mapClubTeamSummary) } : p)),
  },
  get_club_team: {
    method: 'GET',
    path: '/api/orgs/:org_slug/teams/:team_id',
    required: ['org_slug', 'team_id'],
    after: (result) => mapPayload(result, mapClubTeamDetail),
  },
  list_club_fixtures: {
    method: 'GET',
    path: '/api/orgs/:org_slug/fixtures',
    required: ['org_slug'],
    query: (args) => ({
      seasonId: args.season_id as string | undefined,
      teamId: args.team_id as string | undefined,
      from: args.from as string | undefined,
      to: args.to as string | undefined,
    }),
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { fixtures: p.map(mapClubFixture) } : p)),
  },
  get_club_fixture: {
    method: 'GET',
    path: '/api/orgs/:org_slug/fixtures/:fixture_id',
    required: ['org_slug', 'fixture_id'],
    after: (result) => mapPayload(result, mapClubFixtureDetail),
  },
  list_club_races: {
    method: 'GET',
    path: '/api/orgs/:org_slug/races',
    required: ['org_slug'],
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { races: p.map(mapClubRace) } : p)),
  },
  get_club_race: {
    method: 'GET',
    path: '/api/orgs/:org_slug/races/:race_id',
    required: ['org_slug', 'race_id'],
    after: (result) => mapPayload(result, mapClubRace),
  },
  list_club_race_entries: {
    method: 'GET',
    path: '/api/orgs/:org_slug/races/:race_id/entries',
    required: ['org_slug', 'race_id'],
    after: (result) => mapPayload(result, (p) => (Array.isArray(p) ? { entries: p.map(mapClubRaceEntry) } : p)),
  },
  get_club_race_results: {
    method: 'GET',
    path: '/api/public/orgs/:org_slug/races/:race_id/results',
    required: ['org_slug', 'race_id'],
    after: (result) =>
      mapPayload(result, (p) => {
        const body = p as Record<string, unknown> | null;
        if (!body || typeof body !== 'object') return p;
        return {
          race: pickFields(body.race, ['id', 'name', 'raceDate', 'status']),
          results: Array.isArray(body.results)
            ? body.results.map((r) =>
                pickFields(r, [
                  'bibNumber',
                  'name',
                  'category',
                  'ageGroup',
                  'chipTimeMs',
                  'gunTimeMs',
                  'placeOverall',
                  'placeCategory',
                ]),
              )
            : body.results,
        };
      }),
  },
  list_club_members: {
    method: 'GET',
    path: '/api/orgs/:org_slug/members',
    required: ['org_slug'],
    query: (args) => ({
      status: args.status as string | undefined,
      role: args.role as string | undefined,
      limit: args.limit !== undefined ? String(args.limit) : undefined,
      offset: args.offset !== undefined ? String(args.offset) : undefined,
    }),
    after: (result) =>
      mapPayload(result, (p) => {
        const body = p as Record<string, unknown> | null;
        if (!body || typeof body !== 'object') return p;
        return {
          ...body,
          members: Array.isArray(body.members) ? body.members.map(mapClubMember) : body.members,
        };
      }),
  },

  // Club writes (#5538): snake_case args map to the backend's camelCase
  // zod fields; org_slug stays in the path. Staff writes are
  // pac_cordinator-gated; rsvp is member-facing.
  create_club_season: {
    method: 'POST',
    path: '/api/orgs/:org_slug/seasons',
    required: ['org_slug', 'name'],
    body: (args) => ({
      name: args.name,
      description: args.description,
      startDate: args.start_date,
      endDate: args.end_date,
      priceCents: args.price_cents,
      capacity: args.capacity,
      siblingDiscountPercent: args.sibling_discount_percent,
    }),
  },
  update_club_season: {
    method: 'PATCH',
    path: '/api/orgs/:org_slug/seasons/:season_id',
    required: ['org_slug', 'season_id'],
    body: (args) => ({
      name: args.name,
      description: args.description,
      startDate: args.start_date,
      endDate: args.end_date,
      priceCents: args.price_cents,
      capacity: args.capacity,
      siblingDiscountPercent: args.sibling_discount_percent,
      isActive: args.is_active,
    }),
  },
  create_club_team: {
    method: 'POST',
    path: '/api/orgs/:org_slug/seasons/:season_id/teams',
    required: ['org_slug', 'season_id', 'name'],
    body: (args) => ({ name: args.name, sortOrder: args.sort_order }),
  },
  update_club_team: {
    method: 'PATCH',
    path: '/api/orgs/:org_slug/teams/:team_id',
    required: ['org_slug', 'team_id'],
    body: (args) => ({ name: args.name, sortOrder: args.sort_order }),
  },
  delete_club_team: {
    method: 'DELETE',
    path: '/api/orgs/:org_slug/teams/:team_id',
    required: ['org_slug', 'team_id'],
  },
  set_club_team_staff: {
    method: 'PUT',
    path: '/api/orgs/:org_slug/teams/:team_id/staff',
    required: ['org_slug', 'team_id', 'staff'],
    body: (args) => ({
      staff: (args.staff as Record<string, unknown>[]).map((s) => ({ memberId: s.member_id, role: s.role })),
    }),
    after: (result) =>
      mapPayload(result, (p) => {
        const body = p as Record<string, unknown> | null;
        if (!body || typeof body !== 'object') return p;
        return {
          ...body,
          staff: Array.isArray(body.staff) ? body.staff.map((s) => pickFields(s, CLUB_STAFF_KEYS)) : body.staff,
        };
      }),
  },
  set_club_team_roster: {
    method: 'PUT',
    path: '/api/orgs/:org_slug/teams/:team_id/roster',
    required: ['org_slug', 'team_id', 'roster'],
    body: (args) => ({
      roster: (args.roster as Record<string, unknown>[]).map((r) => ({
        memberId: r.member_id,
        playerNumber: r.player_number,
      })),
    }),
  },
  create_club_fixture: {
    method: 'POST',
    path: '/api/orgs/:org_slug/teams/:team_id/fixtures',
    required: ['org_slug', 'team_id', 'kind', 'title', 'fixture_date'],
    body: clubFixtureBody,
    after: (result) => mapPayload(result, mapClubFixture),
  },
  update_club_fixture: {
    method: 'PATCH',
    path: '/api/orgs/:org_slug/fixtures/:fixture_id',
    required: ['org_slug', 'fixture_id'],
    body: (args) => ({ ...clubFixtureBody(args), status: args.status }),
  },
  rsvp_club_fixture: {
    method: 'PUT',
    path: '/api/orgs/:org_slug/fixtures/:fixture_id/rsvp',
    required: ['org_slug', 'fixture_id', 'member_id', 'status'],
    body: (args) => ({ memberId: args.member_id, status: args.status, note: args.note }),
  },
};

/** Required MCP argument names for tools without a ToolSpec entry. */
const CUSTOM_REQUIRED_ARGS: Record<string, string[]> = {
  copy_menu_month: ['source_month', 'target_month'],
};

/** Required MCP argument names for a canonical tool ([] when none). */
export function requiredArgsFor(name: string): string[] {
  return TOOL_SPECS[name]?.required ?? CUSTOM_REQUIRED_ARGS[name] ?? [];
}

export async function handleTool({
  env,
  ctx,
  name,
  args,
  idempotencyKey,
  correlationId,
}: ToolHandlerArgs): Promise<ApiCallResult | undefined> {
  // sign_out talks to the regional auth server, not the backend API — it
  // has no ToolSpec entry. The family benefits tools serve static repo
  // content (#5448) — they have no ToolSpec entry either.
  if (name === 'sign_out') return signOut(env, ctx);
  // copy_menu_month fans out to one calendar read plus one clone call per
  // menu day — too much orchestration for the spec table.
  if (name === 'copy_menu_month') return copyMenuMonth(env, ctx, args, correlationId, idempotencyKey);
  if (FAMILY_BENEFITS_TOOLS.has(name)) return familyBenefitsResult(name, args, ctx.country);
  const spec = TOOL_SPECS[name];
  if (!spec) return undefined;
  if (spec.required) requireArgs(args, ...spec.required);
  const query = spec.query?.(args, ctx) ?? {};
  // A role-gated tool was authorized for its target school (#4128). Send
  // that school so the backend checks the same school, not the active one.
  if (getToolPolicy(name)?.requiredRoles.length && !query.schoolSlug) {
    query.schoolSlug = targetSchoolFor(args, ctx);
  }
  const result = await callPaxaverApi(env, ctx, {
    method: spec.method,
    path: typeof spec.path === 'function' ? spec.path(args, ctx) : resolvePath(spec.path, args),
    body: spec.body?.(args, ctx),
    query,
    idempotencyKey,
    correlationId,
  });
  spec.after?.(result, args, ctx, env);
  return { ...result, schoolSlug: query.schoolSlug };
}
