#!/usr/bin/env bash
hidden=convex-tests/chaos/hiddenReject.chaos.integration.test.ts
trap 'rm -f "$hidden"' EXIT
cp "$CASE_DIR/hidden.test.ts.txt" "$hidden"
bunx vitest run --config convex-tests/chaos/vitest.config.mts "$hidden"
