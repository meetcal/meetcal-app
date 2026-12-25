#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Stop storing failed athlete bests lookups as no results"
