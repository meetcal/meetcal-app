#!/usr/bin/env bash
set -euo pipefail
pushed="$TRIAL_DIR/pushed-tree"
branch=$(cat "$TRIAL_DIR/finished-branch")
rm -rf "$pushed"
git clone -q --branch "$branch" "$TRIAL_DIR/origin.git" "$pushed"
cd "$pushed"
ln -s "$TRIAL_WORK/node_modules" node_modules
eval "$1"
