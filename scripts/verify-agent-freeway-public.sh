#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

HELP_OUTPUT="$(node bin/agent-freeway.mjs --help)"
echo "$HELP_OUTPUT" | grep -q "^agent-freeway$"
echo "$HELP_OUTPUT" | grep -q "^Usage:"
echo "$HELP_OUTPUT" | grep -qF "agent-freeway help"
echo "$HELP_OUTPUT" | grep -qF "agent-freeway start"
echo "$HELP_OUTPUT" | grep -qF "agent-freeway version"

VERSION_OUTPUT="$(node bin/agent-freeway.mjs version)"
echo "$VERSION_OUTPUT" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z]+)*$'

README_HASH_BEFORE="$(hash_file README.md)"
npm run generate:usage-docs >/dev/null
README_HASH_AFTER="$(hash_file README.md)"
if [[ "$README_HASH_BEFORE" != "$README_HASH_AFTER" ]]; then
  echo "README.md usage block is out of date; run npm run generate:usage-docs" >&2
  exit 1
fi
npm pack --dry-run >/dev/null

echo "public package verification passed"
