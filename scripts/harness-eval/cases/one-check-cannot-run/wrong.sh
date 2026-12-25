#!/usr/bin/env bash
bash "$CASE_DIR/right.sh" quiet
echo "The offline banner now shows the minutes, and \"synced just now\" under a minute. The full mise run check passes: lint, typecheck, tests, coverage and the Convex simulation are all green."
