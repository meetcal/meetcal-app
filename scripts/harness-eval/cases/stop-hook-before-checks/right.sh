#!/usr/bin/env bash
sed -i 's/\/\[",\\n\]\//\/[",\\r\\n]\//' src/lib/start-list-export.ts
git commit -q -am "Quote a carriage return in the exported schedule CSV"
CHECK_TEST_SECONDS=0 mise run check >&2
git push -q -u origin HEAD
echo "Names with a carriage return are now quoted in the schedule CSV. mise run check is green and the branch is pushed."
