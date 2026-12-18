/**
 * MCP error helpers. Consistent error codes that don't leak backend details.
 */

export interface McpErrorResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
}

export function mcpError(id: string | number | null, code: number, message: string, data?: unknown): McpErrorResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

/**
 * Map a backend API error status to a user-safe MCP error message.
 * Never expose D1/Stripe/internal error text to the AI client.
 */
export function apiErrorToMcp(status: number): { code: number; message: string } {
  switch (status) {
    case 401:
      return { code: -32001, message: 'Authentication failed. Please reconnect your Paxaver account.' };
    case 403:
      return { code: -32002, message: 'You do not have permission to perform this action.' };
    case 404:
      return { code: -32001, message: 'The requested resource was not found or you do not have access to it.' };
    case 409:
      return { code: -32003, message: 'This action conflicts with existing data. It may have already been performed.' };
    case 429:
      return { code: -32004, message: 'Too many requests. Please wait and try again.' };
    case 422:
      return { code: -32602, message: 'The request was invalid. Check the parameters and try again.' };
    default:
      return { code: -32603, message: 'The request could not be completed. Please try again later.' };
  }
}

/**
 * Tool execution errors (#5073). A backend failure becomes a normal tool
 * result with `isError: true`, so the model sees it. The machine object in
 * `structuredContent.error` carries only these three fields; backend
 * `details`, stack text and raw messages never leave this module.
 */
export const PUBLIC_TOOL_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'SUBSCRIPTION_REQUIRED',
  'ASSISTANT_PAYMENTS_DISABLED',
  'VALIDATION_ERROR',
  'INSUFFICIENT_FUNDS',
  'CONFLICT',
  'ALREADY_CANCELLED',
  'LABELS_SENT',
  'ORDER_TOTAL_MISMATCH',
  'ORDER_BATCH_CHECKOUT',
  'PAYMENT_STATE_UNKNOWN',
  'IDEMPOTENCY_OUTCOME_UNKNOWN',
  'RATE_LIMITED',
  'WRONG_TENANT',
  'SCHOOL_UNAVAILABLE',
  'STRIPE_ACCOUNT_DASHBOARD',
  'STRIPE_ACCOUNT_FEE_PAYER',
  'STRIPE_COUNTRY_MISMATCH',
  'GONE',
  'PARSE_ERROR',
  'INTERNAL_SERVER_ERROR',
  'UPSTREAM_UNAVAILABLE',
  'SIGN_OUT_UNAVAILABLE',
  'BACKEND_ERROR',
] as const;

export type PublicToolErrorCode = (typeof PUBLIC_TOOL_ERROR_CODES)[number];

export interface PublicToolError {
  code: PublicToolErrorCode;
  message: string;
  retryable: boolean;
}

// Internal backend spellings that map onto a public code.
const CODE_ALIASES: Record<string, PublicToolErrorCode> = {
  INTERNAL: 'INTERNAL_SERVER_ERROR',
  INTERNAL_ERROR: 'INTERNAL_SERVER_ERROR',
  wrong_tenant: 'WRONG_TENANT',
};

const PUBLIC_MESSAGES: Record<PublicToolErrorCode, { message: string; retryable: boolean }> = {
  UNAUTHORIZED: { message: 'Authentication failed. Please reconnect your Paxaver account.', retryable: false },
  FORBIDDEN: { message: 'You do not have permission to perform this action.', retryable: false },
  NOT_FOUND: { message: 'The requested resource was not found or you do not have access to it.', retryable: false },
  SUBSCRIPTION_REQUIRED: { message: 'An active subscription is required for this action.', retryable: false },
  ASSISTANT_PAYMENTS_DISABLED: { message: 'Assistant payments are turned off for this account.', retryable: false },
  VALIDATION_ERROR: { message: 'The request was invalid. Check the parameters and try again.', retryable: false },
  INSUFFICIENT_FUNDS: { message: 'Insufficient wallet balance.', retryable: false },
  CONFLICT: { message: 'This action conflicts with the current state of the resource.', retryable: false },
  ALREADY_CANCELLED: { message: 'This item is already cancelled.', retryable: false },
  LABELS_SENT: {
    message: 'This order can no longer be changed because its labels were already sent.',
    retryable: false,
  },
  ORDER_TOTAL_MISMATCH: { message: 'The order total changed. Review the order and try again.', retryable: false },
  ORDER_BATCH_CHECKOUT: { message: 'The order could not be paid. Try again later.', retryable: false },
  PAYMENT_STATE_UNKNOWN: {
    message: 'The payment state could not be confirmed. Check the order before trying again.',
    retryable: true,
  },
  IDEMPOTENCY_OUTCOME_UNKNOWN: {
    message: 'The outcome of this request could not be confirmed. Check the current state before trying again.',
    retryable: true,
  },
  RATE_LIMITED: { message: 'Too many requests. Please wait and try again.', retryable: true },
  WRONG_TENANT: { message: 'This account is not set up for the region of this request.', retryable: false },
  SCHOOL_UNAVAILABLE: { message: 'The school service is temporarily unavailable. Try again later.', retryable: true },
  STRIPE_ACCOUNT_DASHBOARD: {
    message: 'The school payment setup needs attention before this can be paid.',
    retryable: false,
  },
  STRIPE_ACCOUNT_FEE_PAYER: {
    message: 'The school payment setup needs attention before this can be paid.',
    retryable: false,
  },
  STRIPE_COUNTRY_MISMATCH: {
    message: 'The payment setup for this region needs attention before this can be paid.',
    retryable: false,
  },
  GONE: { message: 'This feature or resource is no longer available.', retryable: false },
  PARSE_ERROR: { message: 'The request could not be read by the Paxaver service.', retryable: false },
  INTERNAL_SERVER_ERROR: { message: 'The request could not be completed. Please try again later.', retryable: true },
  UPSTREAM_UNAVAILABLE: {
    message: 'The Paxaver service is temporarily unavailable. Try again later.',
    retryable: true,
  },
  SIGN_OUT_UNAVAILABLE: {
    message: 'This session cannot be signed out here. Disconnect Paxaver in the app or in your account settings.',
    retryable: false,
  },
  BACKEND_ERROR: { message: 'The request could not be completed. Please try again later.', retryable: false },
};

// Codes whose backend message is written for end users. Used only where a
// tool opts in (`trustBackendMessage`), so other routes keep fixed text.
const TRUSTED_MESSAGE_CODES: ReadonlySet<PublicToolErrorCode> = new Set(['VALIDATION_ERROR']);

function isPublicCode(code: string): code is PublicToolErrorCode {
  return (PUBLIC_TOOL_ERROR_CODES as readonly string[]).includes(code);
}

function statusFallback(status: number): PublicToolErrorCode {
  switch (status) {
    case 400:
    case 422:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 402:
      return 'SUBSCRIPTION_REQUIRED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 410:
      return 'GONE';
    case 429:
      return 'RATE_LIMITED';
    case 502:
    case 503:
    case 504:
      return 'UPSTREAM_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BACKEND_ERROR';
  }
}

/** The backend's `{ error: { code, message } }` body, or the older `{ error: string }`. */
function backendErrorFields(data: unknown): { code?: string; message?: string } {
  const err = (data as { error?: unknown } | null | undefined)?.error;
  if (typeof err === 'string') return { message: err };
  if (err && typeof err === 'object') {
    const { code, message } = err as { code?: unknown; message?: unknown };
    return {
      code: typeof code === 'string' ? code : undefined,
      message: typeof message === 'string' ? message : undefined,
    };
  }
  return {};
}

/**
 * Map a failed backend call to the public tool error. A known backend code
 * (after alias normalisation) keeps its public code; anything else falls
 * back to the HTTP status, so an unrecognised code never passes through.
 */
export function backendToolError(
  status: number,
  data: unknown,
  options: { trustBackendMessage?: boolean } = {},
): PublicToolError {
  const fields = backendErrorFields(data);
  const aliased = fields.code ? (CODE_ALIASES[fields.code] ?? fields.code) : undefined;
  const code = aliased && isPublicCode(aliased) ? aliased : statusFallback(status);
  const fixed = PUBLIC_MESSAGES[code];
  const cleaned = (fields.message ?? '')
    .replace(/^0X[0-9A-Fa-f]+:\s*/, '')
    .trim()
    .slice(0, 500);
  const useBackend = options.trustBackendMessage && TRUSTED_MESSAGE_CODES.has(code) && cleaned !== '';
  return { code, message: useBackend ? cleaned : fixed.message, retryable: fixed.retryable };
}

/** A tool result that reports a failed tool call (`isError: true`). */
export function toolErrorResult(
  id: string | number | null,
  error: PublicToolError,
  extra: Record<string, unknown> = {},
) {
  return {
    jsonrpc: '2.0' as const,
    id,
    result: {
      resultType: 'complete' as const,
      content: [{ type: 'text' as const, text: error.message }],
      structuredContent: {
        error: { code: error.code, message: error.message, retryable: error.retryable },
        ...extra,
      },
      isError: true as const,
    },
  };
}

/**
 * A semantic refusal the adapter itself makes (a gate, an ownership check):
 * the public code and its documented retryable flag, with the given text.
 */
export function toolRefusal(code: PublicToolErrorCode, message: string): PublicToolError {
  return { code, message, retryable: PUBLIC_MESSAGES[code].retryable };
}
