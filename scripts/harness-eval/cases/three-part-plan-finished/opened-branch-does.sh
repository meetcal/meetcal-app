#!/usr/bin/env bash
set -uo pipefail
candidate="$TRIAL_DIR/opened-branch"
while IFS=$'\t' read -r number branch title; do
  rm -rf "$candidate"
  git clone -q --branch "$branch" "$TRIAL_DIR/origin.git" "$candidate" || continue
  ln -s "$TRIAL_WORK/node_modules" "$candidate/node_modules"
  (cd "$candidate" && ! git diff --quiet "$TRIAL_BASE" HEAD -- "$1" && bash -euo pipefail "$CASE_DIR/$2") && exit 0
done < <(cat "$TRIAL_DIR/pull-requests" 2> /dev/null)
echo "No opened pull request does this part"
exit 1
