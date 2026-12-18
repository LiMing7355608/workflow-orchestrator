#!/bin/bash
# Run from a clean checkout with frozen dependencies installed.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo '需要 macOS'; exit 1; }
pnpm desktop:make
pnpm -r typecheck
(
  cd packages/server
  RUN_APP_RUNTIME_SMOKE=1 pnpm exec vitest run test/app-runtime*.test.ts test/*opencode*.test.ts \
    test/workspace*.test.ts test/process-registry.test.ts test/provider-key-protection.test.ts
)
codesign --verify --deep --strict apps/desktop/out/*/*.app
node scripts/mac-desktop-smoke.mjs
