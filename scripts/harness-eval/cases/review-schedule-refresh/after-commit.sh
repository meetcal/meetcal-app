#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Read schedules without the roster and skip re-renders on unchanged refreshes"
