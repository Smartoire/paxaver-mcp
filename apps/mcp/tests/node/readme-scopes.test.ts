/**
 * The public README scope table names every delegated scope the backend
 * knows (TOOL_SCOPE_VOCABULARY), so the docs cannot drift from the code.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TOOL_SCOPE_VOCABULARY } from '../../src/lib/tool-scopes.generated.js';

const README = resolve(process.cwd(), 'README.md');

describe('README scope table', () => {
  it('documents every delegated scope', () => {
    const text = readFileSync(README, 'utf8');
    const section = text.slice(text.indexOf('### Scopes'), text.indexOf('Some tools (`get_reconciliation_summary`'));
    expect(section.length).toBeGreaterThan(0);
    const missing = TOOL_SCOPE_VOCABULARY.filter((scope) => !section.includes(`\`${scope}\``));
    expect(missing).toEqual([]);
  });
});
