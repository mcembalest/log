#!/bin/bash
# Run from a clean copy. Keep test state separate from any installed Log.
set -eu
cd "$(dirname "$0")/.."
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
export LOG_HOME="$state"
bun install --frozen-lockfile --ignore-scripts
(cd web && bun install --frozen-lockfile --ignore-scripts)
bun run check
bun scripts/build-docs.ts --check
node scripts/refresh-shots.mjs --check
node --test --test-concurrency=2 artifacts/*.test.ts harness/*.test.ts memory/*.test.ts server/*.test.ts ref/*.test.ts usage/*.test.ts todos/*.test.ts explorer/*.test.ts
bun test workers/runner.test.ts workers/capacity.test.ts scripts/deploy.test.ts
(cd web && bun run build)
python3 scripts/check-startup.py
