/**
 * Schema mismatches in tool output are reported (#5073): a nullable union that
 * degrades to null and a missing required key each produce one report with the
 * schema path, never the value.
 */

import { describe, it, expect, vi } from 'vitest';
import { coerceOutput, type SchemaMismatchHandler } from '../src/tools/coerce.js';

const schema = {
  type: 'object',
  required: ['id'],
  properties: {
    id: { type: 'string' },
    note: { type: ['object', 'null'], properties: { text: { type: 'string' } } },
    items: { type: 'array', items: { type: 'object', properties: { label: { type: ['string', 'null'] } } } },
  },
};

describe('coerceOutput mismatch reports', () => {
  it('reports a nullable union that degrades to null, by path, without the value', () => {
    const report = vi.fn<SchemaMismatchHandler>();
    const out = coerceOutput({ id: 'a', note: [{ secret: 'customer-value' }] }, schema, report);

    expect(out).toEqual({ id: 'a', note: null });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ path: 'note', reason: 'nullable_degraded' });
    expect(JSON.stringify(report.mock.calls)).not.toContain('customer-value');
  });

  it('reports a degraded value inside an array by index', () => {
    const report = vi.fn<SchemaMismatchHandler>();
    coerceOutput({ id: 'a', items: [{ label: 'ok' }, { label: { nested: true } }] }, schema, report);

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ path: 'items[1].label', reason: 'nullable_degraded' });
  });

  it('reports a missing required key', () => {
    const report = vi.fn<SchemaMismatchHandler>();
    coerceOutput({ note: null }, schema, report);

    expect(report).toHaveBeenCalledWith({ path: 'id', reason: 'missing_required' });
  });

  it('reports nothing for conforming output', () => {
    const report = vi.fn<SchemaMismatchHandler>();
    coerceOutput({ id: 'a', note: { text: 'hi' }, items: [{ label: null }] }, schema, report);

    expect(report).not.toHaveBeenCalled();
  });

  it('works without a handler', () => {
    expect(coerceOutput({ id: 'a', note: [] }, schema)).toEqual({ id: 'a', note: null });
  });
});
