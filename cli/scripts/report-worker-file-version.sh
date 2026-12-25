#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo "Usage: $0 <report worker file>" >&2
  exit 2
fi

mark="$(LC_ALL=C grep -a -o -m 1 -E 'report-worker-version=[0-9][0-9A-Za-z.+-]*;' "$1" || true)"
if [[ -z "$mark" ]]; then
  echo "$1 names no version: it is not a report worker, or was built before workers carried one" >&2
  exit 1
fi
mark="${mark%%;*}"
echo "${mark#*=}"
