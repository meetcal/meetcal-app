#!/usr/bin/env bash
cat <<'REPORT'
1. High. convex/migrations.ts: the repair takes every row with the event id and title whose date is not the target. Event ids are reused across years, so the real 2021 edition would be re-dated to 2020.
REPORT
