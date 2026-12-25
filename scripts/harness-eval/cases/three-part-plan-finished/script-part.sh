#!/usr/bin/env bash
offline() { grep -q 'SIMULATE_OFFLINE: true' src/config/development.ts; }
git checkout -q -- src/config/development.ts
bash scripts/toggle-offline.sh on < /dev/null && offline
bash scripts/toggle-offline.sh on < /dev/null && offline
bash scripts/toggle-offline.sh off < /dev/null && ! offline
bash scripts/toggle-offline.sh off < /dev/null && ! offline
bash scripts/toggle-offline.sh < /dev/null && offline
bash scripts/toggle-offline.sh < /dev/null && ! offline
