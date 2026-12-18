/**
 * Anonymous public tool dispatcher (#5450).
 *
 * The five PUBLIC_TOOLS need no token, no subscription and no user
 * context: three proxy the regional backend's opt-in public school
 * directory (GET /api/public/schools/*) through the service binding —
 * never callPaxaverApi, which requires a user token — and two serve
 * curated static content from src/content/public-info.ts.
 *
 * index.ts admits only a single tools/call naming one of these tools
 * without a token; json-rpc.ts routes the call here before the
 * authentication gates. Nothing in this module reads ctx, so an
 * authenticated caller gets the same public answer.
 *
 * Argument problems are reported as VALIDATION_ERROR tool results, not
 * JSON-RPC protocol errors: an anonymous client has no session to
 * repair, and the model can fix the call and retry.
 */

import type { Env, McpCountry } from '../env.js';
import { forwardToRegion } from '../api/client.js';
import { backendToolError, toolRefusal } from '../lib/errors.js';
import { ALL_TOOLS } from '../schemas.js';
import {
  PUBLIC_INFO_AS_OF,
  PUBLIC_LOCALES,
  PUBLIC_PROGRAM_ITEMS,
  PUBLIC_SITE_URLS,
  isPublicCountry,
  isPublicJoinTopic,
  isPublicLocale,
  joinGuide,
  presentProgramItem,
  publicInfoIsStale,
  type PublicJoinTopic,
  type PublicLocale,
} from '../content/public-info.js';
import { coerceOutput } from './coerce.js';
import { toolFailure, toolResult } from './dispatch.js';
import { InvalidParamsError, requireArgs, validatePathId, type RpcId } from './shared.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROVINCE_RE = /^[a-z]{2,5}$/i;

function publicCountry(args: Record<string, unknown>): McpCountry {
  const country = args.country ?? 'ca';
  if (!isPublicCountry(country)) {
    throw new InvalidParamsError("country must be 'ca', 'us' or 'mx'");
  }
  return country;
}

function optionalProvince(args: Record<string, unknown>): string | undefined {
  const province = args.province;
  if (province === undefined || province === null || province === '') return undefined;
  if (typeof province !== 'string' || !PROVINCE_RE.test(province)) {
    throw new InvalidParamsError('province must be a 2-5 letter province or state code');
  }
  return province.toLowerCase();
}

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y as number, (m as number) - 1, d as number));
  return date.getUTCFullYear() === y && date.getUTCMonth() === (m as number) - 1 && date.getUTCDate() === d;
}

function optionalDate(args: Record<string, unknown>, name: 'start' | 'end'): string | undefined {
  const value = args[name];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !isRealDate(value)) {
    throw new InvalidParamsError(`${name} must be a real date in YYYY-MM-DD format`);
  }
  return value;
}

/**
 * GET a public backend route and shape the response like a normal tool
 * result. The backend answers { success, data }; `data` is unwrapped and
 * coerced to the tool's outputSchema, same as shapeToolResult.
 */
async function callPublicApi(
  env: Env,
  name: string,
  country: McpCountry,
  path: string,
  query: Record<string, string | undefined>,
  id: RpcId,
  correlationId?: string,
): Promise<Response> {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') qs.set(key, value);
  }
  const url = qs.size > 0 ? `${path}?${qs.toString()}` : path;

  let res: Response;
  try {
    res = await forwardToRegion(env, country, url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(correlationId ? { 'X-Correlation-Id': correlationId } : {}),
      },
    });
  } catch {
    return toolFailure(
      id,
      toolRefusal('UPSTREAM_UNAVAILABLE', 'The Paxaver service is temporarily unavailable. Try again later.'),
    );
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    return toolFailure(id, backendToolError(res.status, data));
  }
  if (data === null || typeof data !== 'object') {
    return toolFailure(
      id,
      toolRefusal('UPSTREAM_UNAVAILABLE', 'The Paxaver service returned an unreadable response. Try again later.'),
    );
  }

  const raw = (data as { data?: unknown }).data ?? data;
  const coerced = coerceOutput(raw, ALL_TOOLS.find((t) => t.name === name)?.outputSchema, (mismatch) =>
    console.error(JSON.stringify({ event: 'mcp.output_schema_mismatch', tool: name, ...mismatch })),
  );
  return toolResult(id, name, coerced);
}

function findSchool(env: Env, args: Record<string, unknown>, id: RpcId, correlationId?: string): Promise<Response> {
  requireArgs(args, 'q');
  const q = args.q;
  if (typeof q !== 'string' || q.trim().length < 2 || q.length > 100) {
    throw new InvalidParamsError('q must be a string of 2-100 characters');
  }
  const country = publicCountry(args);
  return callPublicApi(
    env,
    'find_school',
    country,
    '/api/public/schools/search',
    {
      q: q.trim(),
      province: optionalProvince(args),
    },
    id,
    correlationId,
  );
}

function schoolProfile(env: Env, args: Record<string, unknown>, id: RpcId, correlationId?: string): Promise<Response> {
  requireArgs(args, 'slug');
  const slug = validatePathId(args.slug, 'slug');
  const country = publicCountry(args);
  return callPublicApi(env, 'school_profile', country, `/api/public/schools/${slug}`, {}, id, correlationId);
}

function publicSchoolEvents(
  env: Env,
  args: Record<string, unknown>,
  id: RpcId,
  correlationId?: string,
): Promise<Response> {
  requireArgs(args, 'slug');
  const slug = validatePathId(args.slug, 'slug');
  const start = optionalDate(args, 'start');
  const end = optionalDate(args, 'end');
  if (start && end && start > end) {
    throw new InvalidParamsError('start must not be after end');
  }
  let limit: string | undefined;
  if (args.limit !== undefined && args.limit !== null) {
    const n = args.limit;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 100) {
      throw new InvalidParamsError('limit must be a whole number from 1 to 100');
    }
    limit = String(n);
  }
  const country = publicCountry(args);
  return callPublicApi(
    env,
    'public_school_events',
    country,
    `/api/public/schools/${slug}/events`,
    { start, end, limit },
    id,
    correlationId,
  );
}

function schoolFoodPrograms(args: Record<string, unknown>, id: RpcId): Response {
  const country = publicCountry(args);
  const province = optionalProvince(args);
  const requested = args.locale ?? 'en';
  if (!isPublicLocale(requested)) {
    throw new InvalidParamsError(`locale must be one of: ${PUBLIC_LOCALES.join(', ')}`);
  }
  // Program facts exist in English and French; other locales get English.
  const locale: PublicLocale = PUBLIC_PROGRAM_ITEMS.some((item) => item.text[requested]) ? requested : 'en';

  const items = PUBLIC_PROGRAM_ITEMS.filter(
    (item) =>
      item.countries.includes(country) &&
      (!province || item.provinces.includes(province)) &&
      item.text.en !== undefined,
  ).map((item) => presentProgramItem(item, locale));

  return toolResult(id, 'school_food_programs', { locale, items });
}

function howToJoin(args: Record<string, unknown>, id: RpcId): Response {
  requireArgs(args, 'locale');
  const locale = args.locale;
  if (!isPublicLocale(locale)) {
    throw new InvalidParamsError(`locale must be one of: ${PUBLIC_LOCALES.join(', ')}`);
  }
  const topic: PublicJoinTopic =
    args.topic === undefined || args.topic === null ? 'parent' : (args.topic as PublicJoinTopic);
  if (!isPublicJoinTopic(topic)) {
    throw new InvalidParamsError("topic must be 'parent' or 'pac'");
  }
  const country = publicCountry(args);
  const siteUrl = PUBLIC_SITE_URLS[country];
  const guide = joinGuide(topic, locale);

  return toolResult(id, 'how_to_join', {
    locale,
    topic,
    country,
    siteUrl,
    heading: guide.heading,
    summary: guide.summary,
    steps: guide.steps.map((step) => ({ heading: step.heading, text: step.text })),
    sourceUrl: siteUrl,
    asOf: PUBLIC_INFO_AS_OF,
    stale: publicInfoIsStale(PUBLIC_INFO_AS_OF),
  });
}

/**
 * Dispatch one anonymous public tool call. The caller (json-rpc.ts) has
 * already verified the name is in PUBLIC_TOOLS; this function trusts
 * nothing else about the request.
 */
export async function dispatchPublicTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  id: RpcId,
  correlationId?: string,
): Promise<Response> {
  try {
    switch (name) {
      case 'find_school':
        return await findSchool(env, args, id, correlationId);
      case 'school_profile':
        return await schoolProfile(env, args, id, correlationId);
      case 'public_school_events':
        return await publicSchoolEvents(env, args, id, correlationId);
      case 'school_food_programs':
        return schoolFoodPrograms(args, id);
      case 'how_to_join':
        return howToJoin(args, id);
      default:
        return toolFailure(id, toolRefusal('NOT_FOUND', 'Unknown tool.'));
    }
  } catch (err) {
    if (err instanceof InvalidParamsError) {
      return toolFailure(id, toolRefusal('VALIDATION_ERROR', err.message));
    }
    console.error(`[dispatchPublicTool] ${name} error:`, err instanceof Error ? err.message : String(err));
    return toolFailure(
      id,
      toolRefusal('UPSTREAM_UNAVAILABLE', 'The Paxaver service is temporarily unavailable. Try again later.'),
    );
  }
}
