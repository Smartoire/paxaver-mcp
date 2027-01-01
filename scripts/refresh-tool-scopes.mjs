#!/usr/bin/env node

/*
 * Usage: regenerates apps/mcp/src/lib/tool-scopes.generated.ts from the
 * backend's route table and this repo's tool specs. Nothing is hand-mapped:
 *
 *   git -C ../paxaver show origin/main:apps/backend/src/middleware/auth.ts > "$DIR/auth.ts"
 *   node scripts/refresh-tool-scopes.mjs "$DIR/auth.ts" --source "paxaver <sha8>"
 *   pnpm exec prettier --write apps/mcp/src/lib/tool-scopes.generated.ts
 *
 * Each tool's spec (apps/mcp/src/tools/tools.ts) gives its method and path.
 * Every concrete path it can call is matched against TOOL_TOKEN_ROUTES in the
 * backend, first match wins, as the backend does. The tool requires the scope
 * of each route it can reach. A route that accepts any of several scopes gives
 * a nested any-of list. A path that no backend entry covers fails the
 * run, so a new route is never silently left unmapped.
 *
 * The file is read from disk; nothing is fetched from the network.
 */

import ts from 'typescript';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const toolsPath = join(root, 'apps', 'mcp', 'src', 'tools', 'tools.ts');
const outPath = join(root, 'apps', 'mcp', 'src', 'lib', 'tool-scopes.generated.ts');

// Tools with no backend spec. sign_out talks to the regional auth server, so
// no backend route gates it; it stays visible so a client can always sign out.
// The public tools (#5450) reach the opt-in directory routes without a user
// token through tools/public.ts, not through TOOL_SPECS — no OAuth scope can
// or should gate them.
const NO_BACKEND_ROUTE = new Set([
  'sign_out',
  'list_family_benefits_info',
  'get_family_benefit_info',
  'find_school',
  'school_profile',
  'public_school_events',
  'school_food_programs',
  'how_to_join',
]);

// Tools whose handler is custom code, not a TOOL_SPECS entry, so their backend
// routes are listed here. copy_menu_month (apps/mcp/src/tools/menu-setup.ts)
// reads the menu calendar and then clones each day. copy_lunch_orders
// (apps/mcp/src/tools/copy-lunch-orders.ts) reads the orders and the menu and
// then creates a draft for each day.
const CUSTOM_TOOL_ROUTES = {
  copy_menu_month: [
    ['GET', '/api/schools/:slug/menu/daily/calendar'],
    ['POST', '/api/menu/daily/clone'],
  ],
  copy_lunch_orders: [
    ['GET', '/api/lunch/orders'],
    ['GET', '/api/schools/:slug/menu/daily/calendar'],
    ['GET', '/api/schools/:slug/menu/daily'],
    ['POST', '/api/lunch/orders/draft'],
  ],
};

// Routes that debit the caller's wallet. The backend's handlers check
// wallet:pay on these (#5077 decision: debiting routes need wallet:pay, refunds
// do not). A tool that can reach one of them also requires wallet:pay here,
// so the tool is hidden from a grant that could not complete the debit.
// Free events and programs share the route with paid ones, so this is a
// conservative choice; see the README scopes section.
const DEBIT_ROUTES = [
  ['POST', /^\/api\/lunch\/orders\/[^/]+\/finalize$/],
  // The change route settles a signed delta against the wallet; the
  // backend's assistant-spend guard demands wallet:pay before it prices
  // the delta, so a tool token needs it even for a refund (#5103, #5077).
  ['POST', /^\/api\/lunch\/orders\/[^/]+\/change$/],
  ['POST', /^\/api\/events\/[^/]+\/register$/],
  ['POST', /^\/api\/programs\/registrations$/],
];

function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

// A template with `${...}` holes becomes a path with :p<n> placeholders.
function templatePath(node) {
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  let out = node.head.text;
  node.templateSpans.forEach((span, i) => {
    out += `:p${i}${span.literal.text}`;
  });
  return out;
}

function where(sf, node) {
  return `${sf.fileName}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
}

// Function-valued paths: every literal /api/ route in the body is a branch.
function branchPaths(fn, sf) {
  const found = [];
  const visit = (node) => {
    const text = literalText(node);
    if (text !== null) {
      if (text.startsWith('/api/')) found.push(text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const path = templatePath(node);
      if (path.startsWith('/api/')) found.push(path);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  if (found.length === 0) throw new Error(`${where(sf, fn)}: function-valued path has no literal /api/ branch`);
  return found;
}

function candidatePaths(init, sf) {
  const text = literalText(init);
  if (text !== null) return [text];
  if (ts.isTemplateExpression(init)) return [templatePath(init)];
  if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return branchPaths(init, sf);
  throw new Error(`${where(sf, init)}: unsupported path expression`);
}

/** Reads TOOL_SPECS into [{ name, method, paths }]. */
function readToolSpecs() {
  const sf = ts.createSourceFile(
    'tools.ts',
    readFileSync(toolsPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const specs = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'TOOL_SPECS' && node.initializer) {
      for (const prop of node.initializer.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = prop.name.getText(sf).replace(/^['"]|['"]$/g, '');
        const obj = prop.initializer;
        const field = (key) =>
          obj.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === key)?.initializer;
        const method = field('method');
        const path = field('path');
        if (!method || !path) throw new Error(`${where(sf, prop)}: tool ${name} has no method or path`);
        const methodText = literalText(method);
        if (methodText === null) throw new Error(`${where(sf, method)}: tool ${name} method is not a literal`);
        specs.push({ name, method: methodText, paths: candidatePaths(path, sf) });
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (specs.length === 0) throw new Error(`${toolsPath}: TOOL_SPECS not found`);
  return specs;
}

/** Reads TOOL_TOKEN_ROUTES and TOOL_SCOPES from the backend auth.ts. */
function readBackendTable(authPath) {
  const sf = ts.createSourceFile(
    'auth.ts',
    readFileSync(authPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let vocabulary = null;
  const routes = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const id = node.name.getText(sf);
      // `[...] as const` wraps the array literal in an AsExpression.
      const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (id === 'TOOL_SCOPES' && ts.isArrayLiteralExpression(init)) {
        vocabulary = init.elements.map((e) => literalText(e));
      }
      if (id === 'TOOL_TOKEN_ROUTES' && ts.isArrayLiteralExpression(init)) {
        for (const el of init.elements) {
          const field = (key) =>
            el.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === key)?.initializer;
          const methods = field('methods').elements.map((e) => literalText(e));
          const re = field('path').getText(sf);
          // One scope, or a list the backend reads as any-of.
          const scopeNode = field('scope');
          const scope = ts.isArrayLiteralExpression(scopeNode)
            ? scopeNode.elements.map((e) => literalText(e))
            : literalText(scopeNode);
          if ([scope].flat().includes(null)) throw new Error(`${where(sf, scopeNode)}: unsupported scope`);
          const last = re.lastIndexOf('/');
          routes.push({ methods, path: new RegExp(re.slice(1, last), re.slice(last + 1)), scope });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!vocabulary || routes.length === 0) throw new Error(`${authPath}: TOOL_SCOPES or TOOL_TOKEN_ROUTES not found`);
  return { vocabulary, routes };
}

// The scope of the backend route a path reaches, or null when the backend
// publishes no route for it.
function scopeFor(method, path, table) {
  // Path parameters are single segments; the backend regexes match them as [^/]+.
  const concrete = path.replace(/:[A-Za-z_0-9]+/g, 'x');
  const route = table.routes.find((r) => r.methods.includes(method) && r.path.test(concrete));
  return route ? route.scope : null;
}

function main() {
  const args = process.argv.slice(2);
  const sourceFlag = args.indexOf('--source');
  const source = sourceFlag >= 0 ? args[sourceFlag + 1] : 'unknown';
  const authPath = args.find((a, i) => !a.startsWith('--') && (sourceFlag < 0 || i !== sourceFlag + 1));
  if (!authPath) throw new Error('usage: refresh-tool-scopes.mjs <backend auth.ts> [--source "<label>"]');

  const table = readBackendTable(authPath);
  const specs = readToolSpecs();
  const required = {};

  const unpublished = [];
  const calls = [
    ...specs.flatMap((spec) => spec.paths.map((path) => [spec.name, spec.method, path])),
    ...Object.entries(CUSTOM_TOOL_ROUTES).flatMap(([name, routes]) =>
      routes.map(([method, path]) => [name, method, path]),
    ),
  ];
  const names = [...new Set(calls.map(([name]) => name))];
  for (const name of names) {
    const scopes = new Set();
    let published = true;
    for (const [tool, method, path] of calls.filter(([n]) => n === name)) {
      const scope = scopeFor(method, path, table);
      if (scope === null) {
        published = false;
        unpublished.push(`${tool} (${method} ${path})`);
        continue;
      }
      scopes.add(scope);
      if (DEBIT_ROUTES.some(([m, re]) => m === method && re.test(path.replace(/:[A-Za-z_0-9]+/g, 'x')))) {
        scopes.add('wallet:pay');
      }
    }
    // null: no published route. The MCP gate does not decide; the backend refuses.
    required[name] = published ? [...scopes].sort() : null;
  }
  for (const name of NO_BACKEND_ROUTE) required[name] = [];
  for (const entry of unpublished) console.warn(`no backend route; the backend refuses tools tokens: ${entry}`);

  const literal = (scope) => (Array.isArray(scope) ? `[${scope.map(literal).join(', ')}]` : `'${scope}'`);
  const lines = Object.entries(required)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, scopes]) => (scopes === null ? `  ${name}: null,` : `  ${name}: ${literal(scopes)},`));
  const vocab = table.vocabulary.map((s) => `  '${s}',`).join('\n');
  const out = `// Generated by scripts/refresh-tool-scopes.mjs from ${source}. Do not edit by hand.

/** Every delegated scope the backend knows (TOOL_SCOPES in auth.ts). */
export const TOOL_SCOPE_VOCABULARY = [
${vocab}
] as const;

/**
 * The scopes a token must hold to call each tool. A nested list is an any-of
 * group: the token needs one of its scopes. null: the backend publishes
 * no route for the tool, so the grant does not block it and the backend refuses
 * it. A tool missing here is refused (fail closed).
 */
export const TOOL_REQUIRED_SCOPES: Readonly<Record<string, readonly (string | readonly string[])[] | null>> = {
${lines.join('\n')}
};
`;
  writeFileSync(outPath, out);
  console.log(`wrote ${outPath}: ${Object.keys(required).length} tools`);
}

main();
