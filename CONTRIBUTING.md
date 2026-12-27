# Contributing

Contributions to the Paxaver MCP server are welcome from the Smartoire team.
This is a proprietary / source-available project (see [`LICENSE`](./LICENSE)),
so external contributions are limited to review and educational purposes.

## Development setup

**Requirements:** Node.js >= 26.8.2 (see [`.nvmrc`](./.nvmrc)) and pnpm >= 10
(see `packageManager` in [`package.json`](./package.json)).

```bash
git clone <repo-url> paxaver-mcp
cd paxaver-mcp
nvm use              # use the pinned Node version
pnpm install
```

### Local secrets

The worker requires no secrets for local development.

For full integration testing, run the Paxaver backend worker locally; the
`API_BASE_URL_*` vars (in `wrangler.jsonc` top-level `vars`) already point at
`http://localhost:8787`. Without the `PAXAVER_API_*` service bindings, the
client falls back to authenticated HTTPS.

### Run locally

```bash
pnpm dev             # wrangler dev (Miniflare) on http://localhost:8787
pnpm dev:staging     # wrangler dev --env staging
```

## Testing

Four Vitest configurations: `vitest.config.ts` (the main suite under
`apps/mcp/tests/`), `vitest.node.config.ts` (Node-pool suites under
`apps/mcp/tests/node/`), `vitest.api.config.ts` (API tests under
`tests/api/`) and `vitest.smoke.config.ts` (post-deploy smoke tests under
`apps/mcp/tests/smoke/`).

```bash
pnpm test            # vitest.config.ts + vitest.node.config.ts
pnpm test:node       # node-pool tests only (apps/mcp/tests/node/**/*.test.ts)
pnpm test:api        # API tests against a running server (needs `pnpm dev`, or MCP_API_URL)
pnpm test:watch      # watch mode for the primary config
```

Test files live in `apps/mcp/tests/` — unit, protocol, auth, and route
suites plus the `node/`, `smoke/` and `fixtures/` subdirectories and shared
helpers (`jwt-auth.ts`, `request.ts`, `alexa-certs.ts`). Key suites:

| File                                   | Coverage                                                 |
| -------------------------------------- | -------------------------------------------------------- |
| `apps/mcp/tests/authz.test.ts`         | `canSeeTool`, `checkToolAuthorization`, policy table     |
| `apps/mcp/tests/node/regional.test.ts` | Wrangler config validation, regional routing             |
| `apps/mcp/tests/protocol.test.ts`      | JSON-RPC initialize, tools/list, tools/call, error codes |
| `apps/mcp/tests/safety.test.ts`        | Error sanitization, financial/destructive labeling       |

### Smoke tests

Post-deploy smoke tests hit live endpoints and require network access:

```bash
pnpm smoke:staging
pnpm smoke:prod
```

## Continuous integration

Two workflows remain. Both run on each `v*` tag (or manual dispatch):

- `publish-registry.yml` validates `server.json` and publishes it to the
  public MCP registry.
- `publish-npm.yml` asserts the tag matches the `package.json` version, runs
  typecheck, lint, tests and build, packs the tarball and verifies its file
  list, then publishes `@paxaver/mcp` to npm with npm trusted publishing
  (OIDC — no stored token). A version already on npm is skipped, so
  re-running a tag is safe. A manual dispatch of this workflow runs every
  step except `npm publish`, so it doubles as the release dry run. A failed
  npm publish does not affect the registry publish or the deploy.

Before the first npm publish, a maintainer must add a trusted publisher for
this repository on npmjs.com: GitHub Actions, organization `Smartoire`,
repository `paxaver-mcp`, workflow file `publish-npm.yml`, with `npm publish`
allowed. Until then the publish step fails with an authentication error.
When a publish fails, the step prints the `oidc` lines of the npm debug log.
These lines give the reason that the registry refused the token exchange.

PR checks do not run in GitHub Actions. The DevForge pull gate runs
`scripts/ci.sh` on each pull request to `main` in the pinned
`node:26-bookworm` image and posts the result as the `devforge/gate` commit
status. The gate also runs the full suite on a schedule; the script's scope
decides which checks run:

| Run                                          | When                                                  | Runs                                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DevForge `devforge/gate` (`scope=pr`)        | Each pull request to `main` (same-repo branches only) | Secret scan (`scripts/secret-scan.sh`, gitleaks), release manifest version check, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`, `pnpm build` |
| DevForge `devforge/gate-full` (`scope=full`) | Every 6 hours on `main`, and on demand                | The same steps as the PR gate, plus `pnpm wrangler:check`, then `pnpm test:api` against a local `pnpm dev` server                                               |

The PR check finishes in about a minute. Merge a pull request when
`devforge/gate` is green.

If a full run fails, DevForge opens an issue labelled `ci:full-failed` in the
team's private issue tracker. The issue is not created in this repository.

The full run starts a local `pnpm dev` server, waits until `/health` answers,
runs `pnpm test:api` against it, then stops the server. The step never uses a
deployed environment and needs no secret.

To run the full suite by hand, run `DEVFORGE_CI_SCOPE=full bash scripts/ci.sh`
from the repository root.

The post-deploy smoke tests (`pnpm smoke:staging`, `pnpm smoke:prod`) are not
in CI. They need live services.

## Typecheck

```bash
pnpm typecheck       # tsc --noEmit
```

The project uses `strict` mode and `noUncheckedIndexedAccess`. All type errors
must be resolved before a PR can merge.

## Lint

```bash
pnpm lint            # eslint .
```

ESLint config is in [`eslint.config.mjs`](./eslint.config.mjs) (flat config,
TypeScript-aware). Lint errors must be fixed; warnings should be addressed.

## Build

```bash
pnpm build              # wrangler deploy --dry-run (default env)
pnpm build:staging      # wrangler deploy --dry-run --env staging
pnpm wrangler:check     # dry-run for all environments
```

The build is a Wrangler dry-run — it validates the bundle and config without
deploying. The 6-hour full run on `main` runs `wrangler:check` to ensure all
environments build. The PR check does not run it; run it locally before you
open a pull request.

## Code style

- **TypeScript, strict.** No `any` without an explanatory comment (see
  `apps/mcp/src/server/json-rpc.ts` for the one justified exception).
- **ESM only.** The project uses `"type": "module"` and `.js` import specifiers
  (TypeScript's `verbatimModuleSyntax`).
- **Native `fetch` routing.** Keep route handlers thin; business logic belongs
  in the backend.
- **No business logic in the MCP server.** It is an adapter. If you find
  yourself writing domain rules, they belong in the private backend, not here.
- **Vendored names.** `apps/mcp/src/lib/policies.ts` mirrors the backend's
  capability and role names. If the backend's capability/role model changes,
  update the names to match.
- **Every tool needs a policy entry.** A tool without an entry in
  `TOOL_POLICIES` is rejected as unknown. Add the entry when adding a tool.
- **Errors are sanitized.** Never return raw backend error text to the client.
  Use `apiErrorToMcp` or `mcpError`.
- **Mutations need idempotency.** Mutating tools must set `mutates: true` in
  their policy so the dispatcher includes an `Idempotency-Key`.

## PR process

1. Branch from `main` as `issue-<N>`, named for the issue in the team's
   tracker.
2. Write tests for new behavior. Update existing tests for changed behavior.
3. Ensure all checks pass locally:
   ```bash
   pnpm typecheck && pnpm lint && pnpm test && pnpm wrangler:check
   ```
4. Update [`CHANGELOG.md`](./CHANGELOG.md) under an `## [Unreleased]` section.
5. Open a PR with a clear description. CI must be green before merge. The
   pull request check does not run `wrangler:check`; the 6-hour full run on
   `main` does.
6. Squash-merge to `main`; the merge title carries the issue reference
   (`issue-<N>`).

### Adding a new tool

1. Add the tool definition to `apps/mcp/src/schemas.ts` (add to `ALL_TOOLS`).
2. Add a policy entry in `apps/mcp/src/lib/policies.ts` (`TOOL_POLICIES`).
3. Add a spec entry in `apps/mcp/src/tools/tools.ts` (`TOOL_SPECS`) mapping the
   tool to a backend API path. Mutations get an `Idempotency-Key` automatically
   via `mutates: true` in their policy.
4. Add tests in `apps/mcp/tests/authz.test.ts` (visibility/authorization) and
   `apps/mcp/tests/protocol.test.ts` (dispatch) as appropriate.
5. Document the tool in the internal tool reference (`docs/paxaver-mcp/tools.md`
   in the private Paxaver monorepo).
6. Update the tool count in [`README.md`](./README.md) if needed.

## Questions

Internal team: ping in the Paxaver engineering channel. External: this repo is
source-available for review; we do not accept external PRs at this time.
