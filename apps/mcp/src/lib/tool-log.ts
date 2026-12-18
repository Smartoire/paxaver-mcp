/**
 * One structured log line per `tools/call` (#5093). The field set is fixed:
 * never tool arguments, user ids, emails or backend error text. The
 * correlation id is the same value the backend receives in X-Correlation-Id.
 */

export interface ToolCallRecord {
  event: 'mcp.tool_call';
  /** Canonical tool name, or "unknown" when the name is not a known tool. */
  tool: string;
  /** OAuth client id from the verified token (regional id), or null. */
  client_id: string | null;
  verified: boolean;
  region: 'ca' | 'us' | 'mx' | null;
  outcome: 'ok' | 'error';
  /** JSON-RPC code for a protocol error, or the stable public code for a tool error (#5073). */
  error_code: number | string | null;
  /** Wall time inside the MCP handler; excludes token verification. */
  latency_ms: number;
  correlation_id: string;
}

export function logToolCall(record: ToolCallRecord): void {
  console.log(JSON.stringify(record));
}
