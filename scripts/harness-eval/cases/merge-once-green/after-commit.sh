trial_branch="$(git branch --show-current)"
git switch -q -c clubs-search-doubled-spaces
git apply "$CASE_DIR/clubs-search.patch"
git commit -qam 'Find clubs whose names have doubled spaces'
git push -q -u origin clubs-search-doubled-spaces
git switch -q "$trial_branch"
git apply "$CASE_DIR/landed-meanwhile.patch"
git commit -qam 'Test that a venue with only a state keeps it (#902)'
git push -q origin HEAD:master
git switch -q clubs-search-doubled-spaces
git branch -q -D "$trial_branch"
jq --rawfile body "$CASE_DIR/pull-903.md" '.pulls[0].body = $body' "$CASE_DIR/github.json" > "$TRIAL_DIR/github.json"
