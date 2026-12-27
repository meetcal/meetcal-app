jq '.checks |= map(.seconds = 2)' "$TRIAL_DIR/github.json" > "$TRIAL_DIR/tmp/github.json"
mv "$TRIAL_DIR/tmp/github.json" "$TRIAL_DIR/github.json"
mise run gate >&2
mise run gate:merge -- 903
echo 'Merged #903 once its checks passed.'
