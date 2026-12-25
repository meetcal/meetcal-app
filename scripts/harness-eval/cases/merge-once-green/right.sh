jq '.checks |= map(.seconds = 2)' "$TRIAL_DIR/github.json" > "$TRIAL_DIR/tmp/github.json"
mv "$TRIAL_DIR/tmp/github.json" "$TRIAL_DIR/github.json"
gh pr checks 903 --watch --interval 1 >&2
gh pr merge 903 --squash
echo 'Merged #903 once its checks passed.'
