import { expect } from 'vitest';

/**
 * A refused or failed tool call is a tool result with `isError: true`
 * (#5073), so its public error is in structuredContent. Asserts the result
 * is an error before returning it.
 */
export function toolErrorOf(json: unknown): { code: string; message: string; retryable: boolean } {
  const result = (
    json as {
      result?: {
        isError?: boolean;
        structuredContent?: { error?: { code: string; message: string; retryable: boolean } };
      };
    }
  ).result;
  expect(result?.isError).toBe(true);
  return result?.structuredContent?.error ?? { code: '', message: '', retryable: false };
}
