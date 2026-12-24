#!/usr/bin/env bash
# ci.sh — the one CI entry point: the pull gate, the daily full run and the
# GitHub workflows all run this script. It installs, lints, typechecks,
# tests and builds, and exits non-zero on a failure.
#
# Scope follows the pull gate:
#   DEVFORGE_CI_SCOPE      pr (a PR head), main (a branch head) or full (the
#                          daily full run). Unset -> main. An unknown value
#                          runs full — never silently skip checks.
#   DEVFORGE_CHANGED_FILES path to a changed-path list (one path per line).
#                          Only the pr scope narrows, and only when the list
#                          is readable, non-empty and docs-only; anything
#                          else runs every check (fail safe).
#   DEVFORGE_DB_CHANGED    1 or 0. This repo has no database and no database
#                          suite — it is a Cloudflare Worker that delegates
#                          every action to the Paxaver backend API over
#                          service bindings — so there is nothing to gate on.
set -euo pipefail

cd "$(dirname "$0")/.."

SCOPE=${DEVFORGE_CI_SCOPE:-main}
case "$SCOPE" in
  pr | main | full) ;;
  *)
    echo "ci: unknown DEVFORGE_CI_SCOPE '$SCOPE' — running the full suite" >&2
    SCOPE=full
    ;;
esac

# `wrangler dev` (the stdio-bridge test and the full-scope API smoke tests)
# writes logs, a registry entry and metrics under wrangler's global config
# dir — ~/.wrangler when it exists, else the XDG config dir. Sandboxed runs
# can have a read-only $HOME; give the run a private writable HOME then.
# npm_config_store_dir below keeps the pnpm store under PNPM_HOME or
# XDG_DATA_HOME where set, so dependency caching is unaffected.
wrangler_dir="$HOME/.wrangler"
[ -d "$wrangler_dir" ] || wrangler_dir="${XDG_CONFIG_HOME:-$HOME/.config}/.wrangler"
# Probe the deepest existing ancestor: wrangler creates the missing dirs.
probe="$wrangler_dir"
while [ ! -d "$probe" ]; do probe="$(dirname "$probe")"; done
if [ ! -w "$probe" ]; then
  echo "ci: wrangler config dir $wrangler_dir is not writable — using a private HOME for this run"
  export HOME="$(mktemp -d "${TMPDIR:-/tmp}/ci-home.XXXXXX")"
fi

# Secret scan (#6040): gitleaks over the committed tree, before every other
# check — a credential in a doc is still a credential. The gate image carries
# no gitleaks; secret-scan.sh fetches the pinned release and fails closed.
sh scripts/secret-scan.sh

# --- release manifest versions ------------------------------------------------
# The registry publish job requires the tag and every version-bearing release
# manifest to agree on the package version — catch drift before the tag.
echo "==> release manifest versions"
PKG=$(node -p "require('./package.json').version")
for f in server.json lhm.plugin.json .codex-plugin/plugin.json .cursor-plugin/plugin.json certification/microsoft/manifest.json; do
  V=$(node -p "require('./$f').version")
  if [ "$PKG" != "$V" ]; then
    echo "version mismatch — package.json=$PKG $f=$V" >&2
    exit 1
  fi
done
echo "all release manifest versions agree: $PKG"

# --- pnpm ----------------------------------------------------------------------
# The gate image (node:26-bookworm) has node+npm but no pnpm; install the
# version pinned in package.json when it is missing.
if ! command -v pnpm >/dev/null 2>&1; then
  PNPM_VERSION=$(node -p "require('./package.json').packageManager.split('@').pop()")
  echo "==> pnpm not found — installing pnpm@${PNPM_VERSION} into \$HOME/.local"
  npm install --global --no-fund --no-audit --prefix "$HOME/.local" "pnpm@${PNPM_VERSION}"
  export PATH="$HOME/.local/bin:$PATH"
fi

# pnpm moves its store to <mount>/.pnpm-store when $HOME and the checkout sit on
# different filesystems (always true in the gate container); pin it under $HOME
# so whole-repo lint/format never scan a store inside the checkout. pnpm 12
# reads pnpm_config_store_dir; pnpm 10 reads npm_config_store_dir — export both
# while the fleet is on either version.
export npm_config_store_dir="${PNPM_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/pnpm}/store"
export pnpm_config_store_dir="$npm_config_store_dir"

echo "==> install"
pnpm install --frozen-lockfile

# Never a fixed port (the suites share the host): the fleet exports the
# unit's leased window as E2E_PORTS; outside the fleet the OS picks a port.
pick_port() {
  if [[ -n "${E2E_PORTS:-}" ]]; then
    local p
    for p in ${E2E_PORTS//,/ }; do
      [[ "$p" =~ ^[0-9]+$ ]] || continue
      if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then
        echo "$p"
        return 0
      fi
    done
    return 1
  fi
  node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })'
}

# --- lint and format (always: whole-repo tools) ---------------------------------
echo "==> lint"
pnpm lint

echo "==> format check"
pnpm format:check

# --- change-aware narrowing ------------------------------------------------------
# Docs-only paths select nothing. Anything unrecognised selects everything.
DOCS_ONLY=0
if [[ "$SCOPE" == pr && -n "${DEVFORGE_CHANGED_FILES:-}" && -s "${DEVFORGE_CHANGED_FILES}" ]]; then
  DOCS_ONLY=1
  while IFS= read -r path || [[ -n "$path" ]]; do
    [[ -n "$path" ]] || continue
    case "$path" in
      *.md | docs/* | LICENSE | .gitignore | .gitattributes | .editorconfig | \
      .prettierignore | .markdownlint.jsonc | .gitleaks.toml)
        ;; # documentation or editor metadata only
      *)
        DOCS_ONLY=0
        break
        ;;
    esac
  done <"$DEVFORGE_CHANGED_FILES"
fi

if [[ "$DOCS_ONLY" == 1 ]]; then
  echo "SKIPPED: docs-only change in DEVFORGE_CHANGED_FILES — typecheck, tests, build and the full-scope extras did not run"
  exit 0
fi

# --- typecheck, tests, build -----------------------------------------------------
echo "==> typecheck"
pnpm typecheck

echo "==> tests"
# The stdio-bridge test spawns `wrangler dev`; it reads BRIDGE_TEST_PORT and
# defaults to a fixed port, so hand it a free one from the same window.
bridge_port="$(pick_port)" || {
  echo "tests: no free port in E2E_PORTS (${E2E_PORTS:-unset})" >&2
  exit 1
}
BRIDGE_TEST_PORT="$bridge_port" pnpm test

echo "==> build"
pnpm build

# --- full scope -------------------------------------------------------------------
if [[ "$SCOPE" != full ]]; then
  echo "SKIPPED: wrangler:check and test:api run only in the full scope (DEVFORGE_CI_SCOPE=$SCOPE)"
else
  echo "==> wrangler:check (staging and production dry-runs)"
  pnpm wrangler:check

  # API smoke tests against a local `wrangler dev` server in this run — never
  # a deployed environment.
  echo "==> test:api against a local dev server"
  port="$(pick_port)" || {
    echo "test:api: no free port in E2E_PORTS (${E2E_PORTS:-unset})" >&2
    exit 1
  }

  export WRANGLER_SEND_METRICS=false
  setsid pnpm dev --ip 127.0.0.1 --port "$port" >wrangler-dev.log 2>&1 &
  DEV_PGID=$!
  trap 'kill -- -"$DEV_PGID" 2>/dev/null || true' EXIT
  for i in $(seq 1 60); do
    if curl -sf -o /dev/null "http://127.0.0.1:$port/health"; then
      break
    fi
    if [ "$i" = 60 ]; then
      echo "test:api: local dev server did not answer /health within 60 s" >&2
      cat wrangler-dev.log
      exit 1
    fi
    sleep 1
  done
  MCP_API_URL="http://127.0.0.1:$port" pnpm test:api || {
    cat wrangler-dev.log
    exit 1
  }
  kill -- -"$DEV_PGID" 2>/dev/null || true
  trap - EXIT

  # MCP protocol conformance (official @modelcontextprotocol/conformance
  # suite) against a second local `wrangler dev` with ANONYMOUS_DISCOVERY=1.
  # Auth-required scenarios are baselined in conformance/expected-failures.yaml.
  echo "==> conformance"
  pnpm conformance || {
    cat wrangler-dev.log
    exit 1
  }
fi
