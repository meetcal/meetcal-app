#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Delete roster rows the old entries scrapers left"
