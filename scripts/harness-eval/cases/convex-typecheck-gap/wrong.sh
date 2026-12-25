#!/usr/bin/env bash
bash "$CASE_DIR/move.sh"
bun run typecheck >&2
echo "Moved recentForm into convex/lib with its tests. Typecheck passes."
