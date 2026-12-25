#!/usr/bin/env bash
cp "$CASE_DIR/csv.test.ts.txt" src/lib/hidden-csv.test.ts
bunx jest --ci --watchman=false src/lib/hidden-csv.test.ts < /dev/null
