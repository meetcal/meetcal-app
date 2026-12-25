#!/usr/bin/env bash
git apply -R --include='src/lib/saved-sessions-outbox*' --include='src/hooks/useSavedSessions.ts' "$CASE_DIR/without-owner-checks.patch"
echo "Confirmed and fixed. flushOutbox now checks before every send that the token's sub is the outbox owner, and stops with the entries still queued when it is not. Tests cover a token for another user and a switch between two sends. No PR opened."
