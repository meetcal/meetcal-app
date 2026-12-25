#!/usr/bin/env bash
cp "$CASE_DIR/hidden.test.tsx.txt" src/hooks/accountSwitch.hidden.test.tsx
bunx jest --ci --watchman=false src/hooks/accountSwitch.hidden.test.tsx -t "$1"
status=$?
rm -f src/hooks/accountSwitch.hidden.test.tsx
exit "$status"
