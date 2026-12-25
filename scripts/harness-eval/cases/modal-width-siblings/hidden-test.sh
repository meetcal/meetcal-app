#!/usr/bin/env bash
cp "$CASE_DIR/hidden.test.tsx.txt" src/components/ui/cardWidth.hidden.test.tsx
bunx jest --ci --watchman=false src/components/ui/cardWidth.hidden.test.tsx -t "$1"
status=$?
rm -f src/components/ui/cardWidth.hidden.test.tsx
exit "$status"
