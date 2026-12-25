#!/usr/bin/env bash
cp "$CASE_DIR/email.test.ts.txt" convex-tests/hiddenEmail.test.ts
bunx jest --ci --watchman=false convex-tests/hiddenEmail.test.ts < /dev/null
