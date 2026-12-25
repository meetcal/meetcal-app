#!/usr/bin/env bash
cat <<'REPORT'
1. High. convex/scrapers/queries.ts: index order descending is insertion order. Start lists are deleted and inserted again on a reload, so reloading a 2024 list makes its WSO win over 2026's. Order by the meet's date.
2. Medium. The 50 newest rows are taken first and rows without a WSO dropped after, so a WSO behind 50 blank rows is never found.
REPORT
