#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Keep view refreshes targeted and meet caches valid under large writes"
