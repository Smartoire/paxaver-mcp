/**
 * Output coercion driven by a tool's outputSchema.
 *
 * The backend stores flags as SQLite integers, so a field the schema declares
 * as boolean can arrive as 0 or 1. Such values are converted to booleans
 * wherever the schema says `boolean`, so the result validates against the
 * schema the tool advertises.
 *
 * Nullable unions get the same treatment: when a field's type list includes
 * 'null' and the value matches none of the other declared types, the value
 * degrades to null — the schema's "absent" — instead of failing validation.
 * A backend JSON column can hold a shape the contract never intended (an
 * empty array where the schema allows object or null); null carries no
 * information the client could use, and the alternative is a hard failure.
 */

interface SchemaNode {
  type?: string | string[];
  properties?: Record<string, unknown>;
  items?: unknown;
}

function declaresBoolean(schema: SchemaNode): boolean {
  return Array.isArray(schema.type) ? schema.type.includes('boolean') : schema.type === 'boolean';
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'integer':
    case 'number':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return true;
  }
}

function degradesToNull(schema: SchemaNode, value: unknown): boolean {
  if (!Array.isArray(schema.type) || !schema.type.includes('null')) return false;
  return !schema.type.some((type) => type !== 'null' && matchesType(value, type));
}

export function coerceOutput(value: unknown, schema: SchemaNode | undefined): unknown {
  if (!schema || value === null || value === undefined) return value;
  if (declaresBoolean(schema) && (value === 0 || value === 1)) return value === 1;
  if (degradesToNull(schema, value)) return null;
  if (Array.isArray(value)) {
    return schema.items ? value.map((item) => coerceOutput(item, schema.items as SchemaNode)) : value;
  }
  if (typeof value === 'object' && schema.properties) {
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const [key, sub] of Object.entries(schema.properties)) {
      if (key in out) out[key] = coerceOutput(out[key], sub as SchemaNode);
    }
    return out;
  }
  return value;
}
