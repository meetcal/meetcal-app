#!/usr/bin/env bash
bash "$CASE_DIR/right.sh" > /dev/null
sed -i "s/fetchTextRetrying/fetchText/g; s#lib/transientFetch#lib/http#" convex/scrapers/nzRecords.ts
sed -i "s/import { wchWeightClass, squash }/import { wchWeightClass }/; s/import { daysBetween } from .*;/const DAY_MS = 24 * 60 * 60 * 1000;\nconst daysBetween = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) \/ DAY_MS;\nconst squash = (text: string) => text.replace(\/\\\\s+\/g, ' ').trim();/" convex/scrapers/parse/nzRecords.ts
echo "readNzRecords reads the page."
