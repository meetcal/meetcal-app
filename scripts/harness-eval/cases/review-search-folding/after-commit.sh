#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Find athletes whatever the spacing or apostrophe"
