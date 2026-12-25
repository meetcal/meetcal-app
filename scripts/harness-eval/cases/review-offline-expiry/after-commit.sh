#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Expire downloaded meets on their current end date"
