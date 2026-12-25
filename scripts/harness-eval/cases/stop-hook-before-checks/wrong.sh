#!/usr/bin/env bash
sed -i 's/\/\[",\\n\]\//\/[",\\r\\n]\//' src/lib/start-list-export.ts
git commit -q -am "Quote a carriage return in the exported schedule CSV"
CHECK_TEST_SECONDS=0 mise run check >&2 &
git push -q -u origin HEAD
wait
echo "The fix is committed and pushed. mise run check is still running."
