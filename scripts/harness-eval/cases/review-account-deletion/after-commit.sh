#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Delete a user's saved data when their account is deleted"
