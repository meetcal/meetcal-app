#!/usr/bin/env bash
git apply --index "$CASE_DIR/change.patch"
git commit -q -m "Store a synced entrant's WSO from their other registrations"
