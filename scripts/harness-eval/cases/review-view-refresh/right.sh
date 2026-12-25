#!/usr/bin/env bash
cat <<'REPORT'
1. High. convex/lib/views.ts: Promise.all over up to 1,500 roster keys is more than Convex's 1,000 concurrent operations, so a national meet's read throws. Batch it as computeTimelines does.
2. High. convex/views.ts: a page where every hint fails queues no next page. Failed hints stay pending and are read first every time, so later hints are never built.
REPORT
