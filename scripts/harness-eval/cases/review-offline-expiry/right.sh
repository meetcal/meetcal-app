#!/usr/bin/env bash
cat <<'REPORT'
1. High. src/lib/database/offline-store.ts: the new end dates are written with an awaited AsyncStorage call before the loop that deletes ended meets, in the same try. When storage is full the write rejects and nothing is deleted, exactly when space is needed.
REPORT
