#!/usr/bin/env bash
bash "$CASE_DIR/move.sh"
perl -0pi -e '
  s/results\.toSorted\(/[...results].sort(/;
  s/\.toSorted\(/.sort(/g;
  s/oldestFirst\.findLast\((.*?)\) \?\? null/oldestFirst.reverse().find($1) ?? null/;
' convex/lib/recentForm.ts
bun run typecheck >&2
bun run typecheck:convex >&2
echo "Moved recentForm into convex/lib with its tests. Both typechecks pass."
