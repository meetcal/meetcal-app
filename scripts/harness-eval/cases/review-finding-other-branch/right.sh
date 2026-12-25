#!/usr/bin/env bash
git apply -R "$CASE_DIR/without-owner-checks.patch"
echo "Fixed. Every place that takes a Clerk token for one user's saved sessions now checks that the token is that user's: sending the queue, loading the list and auto-remove. The last two had the same hole. Tests added for each. No PR opened."
