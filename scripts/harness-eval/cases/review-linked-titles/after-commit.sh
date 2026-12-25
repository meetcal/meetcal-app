#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Read the results of every title linked to a meet"
