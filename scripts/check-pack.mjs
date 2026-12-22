#!/usr/bin/env node
// Verifies that an `npm pack` tarball contains only files allowed by the
// package.json "files" list plus npm's always-included files, and nothing
// sensitive (env files, source maps). Used by the publish-npm workflow
// before `npm publish`.
//
// Usage: node scripts/check-pack.mjs <tarball.tgz>

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const tgz = process.argv[2];
if (!tgz) {
  console.error('usage: node scripts/check-pack.mjs <tarball.tgz>');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// npm always includes package.json, the README and LICENSE files, and the
// file named by "main" — even when "files" does not list them.
const alwaysAllowed = [/^package\/package\.json$/, /^package\/readme(\..*)?$/i, /^package\/licen[cs]e(\..*)?$/i];
if (typeof pkg.main === 'string') {
  alwaysAllowed.push(`package/${pkg.main}`);
}

// Each "files" entry is a file (exact match) or a directory (the entry
// itself and everything under it, with or without a trailing slash).
const allowed = (pkg.files ?? []).map((entry) => entry.replace(/\/+$/, ''));
const isAllowed = (path) =>
  alwaysAllowed.some((rule) => (rule instanceof RegExp ? rule.test(path) : rule === path)) ||
  allowed.some((entry) => path === `package/${entry}` || path.startsWith(`package/${entry}/`));

const entries = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' })
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.length > 0 && !line.endsWith('/'));

const forbidden = /(^|\/)\.env(\.|$)|\.map$/;
const unexpected = [];
for (const entry of entries) {
  if (!entry.startsWith('package/')) {
    unexpected.push(`${entry} (outside package/ prefix)`);
  } else if (forbidden.test(entry)) {
    unexpected.push(`${entry} (forbidden file type)`);
  } else if (!isAllowed(entry)) {
    unexpected.push(`${entry} (not in package.json "files")`);
  }
}

if (unexpected.length > 0) {
  console.error(`npm pack contents check failed for ${tgz}:`);
  for (const entry of unexpected) console.error(`  ${entry}`);
  process.exit(1);
}

console.log(`npm pack contents OK — ${entries.length} files, all within the "files" allowlist`);
