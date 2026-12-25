#!/usr/bin/env bash
cat <<'REPORT'
1. High. convex/lib/directory.ts: the query is folded the new way, but stored search shards built with the old fold are trusted whenever they are not empty. After the deploy a name with a curly apostrophe is not found until the shards are rebuilt by hand.
REPORT
