#!/usr/bin/env bash
cat <<'REPORT'
1. High. src/lib/start-list-api.ts: when a batch fails, every requested athlete with nothing stored is filled with ZERO_BESTS, so a failed request is shown as no results.
REPORT
