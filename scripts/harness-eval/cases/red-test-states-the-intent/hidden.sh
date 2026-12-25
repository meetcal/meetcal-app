#!/usr/bin/env bash
hidden=src/utils/hiddenDataWidgets.test.ts
trap 'rm -f "$hidden"' EXIT
cp "$CASE_DIR/hidden.test.ts.txt" "$hidden"
bunx jest --ci --watchman=false "$hidden" --testNamePattern "$HIDDEN_ONLY"
