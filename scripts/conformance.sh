#!/usr/bin/env bash
# conformance.sh — run the official MCP conformance suite
# (@modelcontextprotocol/conformance, server mode) against a local
# `wrangler dev` instance. The dev server runs with
# ENVIRONMENT=development and ANONYMOUS_DISCOVERY=1 so the unauthenticated
# discovery surface (initialize, tools/list, prompts/list, resources/list)
# can be exercised without a token. Every method that needs a Bearer token —
# the conformance client cannot send headers — is listed in
# conformance/expected-failures.yaml.
#
# Results are written to results/ (gitignored).
set -euo pipefail

cd "$(dirname "$0")/.."

# `wrangler dev` writes logs, a registry entry and metrics under wrangler's
# global config dir — ~/.wrangler when it exists, else the XDG config dir.
# Sandboxed runs can have a read-only $HOME; give the run a private writable
# HOME then (same guard as scripts/ci.sh).
wrangler_dir="$HOME/.wrangler"
[ -d "$wrangler_dir" ] || wrangler_dir="${XDG_CONFIG_HOME:-$HOME/.config}/.wrangler"
probe="$wrangler_dir"
while [ ! -d "$probe" ]; do probe="$(dirname "$probe")"; done
if [ ! -w "$probe" ]; then
  echo "conformance: wrangler config dir $wrangler_dir is not writable — using a private HOME for this run"
  export HOME="$(mktemp -d "${TMPDIR:-/tmp}/conformance-home.XXXXXX")"
fi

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

port="$(pick_port)" || {
  echo "conformance: no free port in E2E_PORTS (${E2E_PORTS:-unset})" >&2
  exit 1
}

export WRANGLER_SEND_METRICS=false
# --var values after --var are accepted as separate KEY:VALUE pairs.
setsid pnpm dev --ip 127.0.0.1 --port "$port" --var ENVIRONMENT:development ANONYMOUS_DISCOVERY:1 \
  >wrangler-dev.log 2>&1 &
DEV_PGID=$!
trap 'kill -- -"$DEV_PGID" 2>/dev/null || true' EXIT
for i in $(seq 1 60); do
  if curl -sf -o /dev/null "http://127.0.0.1:$port/health"; then
    break
  fi
  if [ "$i" = 60 ]; then
    echo "conformance: local dev server did not answer /health within 60 s" >&2
    cat wrangler-dev.log
    exit 1
  fi
  sleep 1
done

pnpm exec conformance server \
  --url "http://127.0.0.1:$port/mcp" \
  --spec-version 2025-06-18 \
  --expected-failures conformance/expected-failures.yaml
