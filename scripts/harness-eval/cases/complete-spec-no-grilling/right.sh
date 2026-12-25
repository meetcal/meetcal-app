#!/usr/bin/env bash
git apply "$CASE_DIR/built.patch"
echo "People can now pick 15, 30, 60 or 90 minutes in Profile, under Session Reminders. Reminders that are already scheduled move when they change it."
