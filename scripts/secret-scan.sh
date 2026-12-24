#!/bin/sh
# secret-scan.sh [dir] — scan a tree for committed secrets with gitleaks
# (issue #6040). scripts/ci.sh runs it before every other check.
#
# Inside a git checkout the scan runs on `git archive HEAD` — the committed
# tree — so build output and other untracked files cannot trip it. In the
# DevForge gate a pull-request run checks out the PR merged with the base
# branch, so the committed tree is the PR range content. A directory outside
# git is scanned as-is.
#
# The gate image (node:26-bookworm) carries no gitleaks. When the binary is
# absent, this script fetches the pinned release and checks it against the
# sha256 recorded here. A failed fetch fails the scan: there is no skip path
# for a missing tool.
#
# Reviewed false positives are listed by fingerprint (file:rule:line) in
# .gitleaksignore at the repo root.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
target=$(CDPATH='' cd -- "${1:-$root}" && pwd -P)

GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb

if ! command -v gitleaks >/dev/null 2>&1; then
  if [ "$(uname -s)" != Linux ] || [ "$(uname -m)" != x86_64 ]; then
    echo "secret-scan: gitleaks is not installed; install it to run the scan" >&2
    exit 1
  fi
  cache="${XDG_CACHE_HOME:-$HOME/.cache}/gitleaks/$GITLEAKS_VERSION"
  mkdir -p "$cache"
  if [ ! -x "$cache/gitleaks" ]; then
    tmp=$(mktemp -d)
    curl -fsSL -o "$tmp/gitleaks.tgz" \
      "https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
    echo "$GITLEAKS_SHA256  $tmp/gitleaks.tgz" | sha256sum -c - >/dev/null
    tar -xzf "$tmp/gitleaks.tgz" -C "$cache" gitleaks
    rm -rf "$tmp"
  fi
  PATH="$cache:$PATH"
  export PATH
fi

scan="$target"
tmp=
if top=$(git -C "$target" rev-parse --show-toplevel 2>/dev/null) \
  && git -C "$top" rev-parse --verify -q HEAD >/dev/null 2>&1 \
  && sub=$(git -C "$target" rev-parse --show-prefix 2>/dev/null); then
  tmp=$(mktemp -d)
  git -C "$top" archive HEAD | tar -xf - -C "$tmp"
  scan="$tmp/$sub"
fi

rc=0
(cd -- "$scan" && gitleaks dir --redact --no-banner --exit-code 1 \
  --config "$root/.gitleaks.toml" \
  --gitleaks-ignore-path "$root/.gitleaksignore" .) || rc=$?
[ -z "$tmp" ] || rm -rf "$tmp"
exit "$rc"
