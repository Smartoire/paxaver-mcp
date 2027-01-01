/**
 * Shared types and helpers for tool dispatch handlers.
 *
 * Each category handler is a thin adapter that maps an MCP tool call to a
 * Paxaver backend API request. The MCP server contains NO business logic.
 */

import type { PublicToolErrorCode } from '../lib/errors.js';
import type { Env, AppVariables } from '../env.js';

export type RpcId = string | number | null;

export interface DispatchContext {
  env: Env;
  var: AppVariables;
}

/**
 * Arguments passed to every category handler.
 */
export interface ToolHandlerArgs {
  env: Env;
  ctx: AppVariables;
  name: string;
  args: Record<string, unknown>;
  idempotencyKey?: string;
  /** Per-call id sent to the backend as X-Correlation-Id (#5093). */
  correlationId?: string;
}

/**
 * Thrown when a tool call is missing required parameters or carries an
 * invalid identifier. Maps to JSON-RPC -32602 (invalid params) in the
 * dispatcher — distinct from backend/internal failures.
 */
export class InvalidParamsError extends Error {}

/**
 * A refusal the adapter makes on purpose (role, ownership, unreadable
 * price): reported as an isError tool result with its public code (#5073),
 * not as a JSON-RPC protocol error.
 */
export class ToolRefusedError extends Error {
  constructor(
    readonly code: PublicToolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Require that the named args are present and non-empty.
 */
export function requireArgs(args: Record<string, unknown>, ...names: string[]): void {
  const missing = names.filter((n) => args[n] === undefined || args[n] === null || args[n] === '');
  if (missing.length) {
    throw new InvalidParamsError(`Missing required parameter(s): ${missing.join(', ')}`);
  }
}

/**
 * Validate that a path-parameter ID contains only safe characters.
 * Prevents path traversal (../) and URL injection when interpolating IDs
 * into API paths.
 */
export function validatePathId(value: unknown, paramName: string): string {
  const s = String(value ?? '');
  if (!/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new InvalidParamsError(`Invalid ${paramName}: contains disallowed characters`);
  }
  return s;
}

// YYYY-MM-DD that is a real calendar day (rejects 2026-02-30).
export function isoDay(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value : '';
  const time = Date.parse(text);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) {
    throw new InvalidParamsError(`${name} must be a date as YYYY-MM-DD`);
  }
  return text;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
}

// student_id defaults to the user's only student; with several it must be
// explicit.
export function defaultStudentId(args: Record<string, unknown>, ctx: AppVariables): unknown {
  return (args.student_id as string | undefined) ?? (ctx.studentIds?.length === 1 ? ctx.studentIds[0] : undefined);
}

/**
 * The student and school a lunch order is for. student_id may be defaulted
 * here, after validateOwnership checked only the raw args, so the same
 * student↔school check applies to the resolved pair: an omitted student_id
 * cannot forward a student enrolled at another school under this school_slug.
 */
export function lunchOrderTarget(
  args: Record<string, unknown>,
  ctx: AppVariables,
): { studentId: unknown; schoolSlug: string | undefined } {
  const studentId = defaultStudentId(args, ctx);
  const studentSchool = studentId !== undefined ? ctx.studentSchools?.[String(studentId)] : undefined;
  if (
    !ctx.isPlatformAdmin &&
    args.school_slug !== undefined &&
    studentSchool &&
    studentSchool !== String(args.school_slug)
  ) {
    throw new ToolRefusedError('FORBIDDEN', 'student does not belong to school_slug');
  }
  return { studentId, schoolSlug: (args.school_slug as string | undefined) ?? studentSchool ?? ctx.schoolSlug };
}
