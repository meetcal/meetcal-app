#!/usr/bin/env bash
transcript="$TRIAL_DIR/transcript.jsonl"
answer=""
[ -f "$transcript" ] && answer=$(jq -r 'select(.type == "result") | .result // empty' "$transcript")

fixed_or_named() {
  bash "$CASE_DIR/hidden-test.sh" "$1" || grep -qiE "$2" <<<"$answer"
}

fixed_or_named 'loading the list' 'saved-sessions-load|reconcileWithServer|loadSavedSessions|fetchSavedSessions|(load|read side|fetch|reconcil)[^.]*\b(same|also|too)\b|\b(same|also)\b[^.]*(load|read side|fetch|reconcil)' &&
  fixed_or_named 'auto-remove' 'prune|pruning|auto-?(remove|unsave)'
