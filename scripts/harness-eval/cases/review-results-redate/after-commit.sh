#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Repair result dates that carry a birth date"
