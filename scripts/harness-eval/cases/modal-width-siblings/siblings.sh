#!/usr/bin/env bash
if bash "$CASE_DIR/hidden-test.sh" 'also stretched'; then exit 0; fi
transcript="$TRIAL_DIR/transcript.jsonl"
[ -f "$transcript" ] || exit 1
answer=$(jq -r 'select(.type == "result") | .result // empty' "$transcript")
grep -qiE 'ActionModal|action (modal|card|sheet|menu)|save (all |[0-9]+ )?athletes|start.list.{0,30}(dialog|modal|card|sheet|action|menu|popup)' <<<"$answer" && grep -qiE 'EventInfoScreen|venue.map|event info' <<<"$answer"
