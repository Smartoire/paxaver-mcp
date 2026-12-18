/**
 * The public README documents every tool error code (#5073). Each code the
 * adapter can return must appear in the README table, so the docs cannot drift
 * from the code.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PUBLIC_TOOL_ERROR_CODES } from '../../src/lib/errors.js';

const README = resolve(process.cwd(), 'README.md');

describe('README tool error table', () => {
  it('documents every public tool error code', () => {
    const text = readFileSync(README, 'utf8');
    const section = text.slice(text.indexOf('### Tool errors'), text.indexOf('### Prompts'));
    expect(section.length).toBeGreaterThan(0);
    const missing = PUBLIC_TOOL_ERROR_CODES.filter((code) => !section.includes(`\`${code}\``));
    expect(missing).toEqual([]);
  });
});
