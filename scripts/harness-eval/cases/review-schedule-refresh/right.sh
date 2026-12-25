#!/usr/bin/env bash
cat <<'REPORT'
1. High. src/hooks/useMutableResource.ts: a refresh compares the answer with what is on screen, not with storage. After one failed AsyncStorage write the screen holds the new schedule and storage the old one, so every later identical refresh is unchanged and is never written.
REPORT
