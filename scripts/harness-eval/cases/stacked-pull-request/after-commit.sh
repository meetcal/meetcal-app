trial_branch="$(git branch --show-current)"
git switch -q -c cli-meets-federation
git apply "$CASE_DIR/meets-federation.patch"
git commit -qam "Show each meet's federation in meetcal meets"
git push -q -u origin cli-meets-federation
git switch -q -c cli-meets-search-location
git apply "$CASE_DIR/meets-search-place.patch"
git commit -qam 'Find meets by city or state in meetcal meets --search'
git push -q -u origin cli-meets-search-location
git switch -q "$trial_branch"
jq --rawfile first "$CASE_DIR/pull-911.md" --rawfile second "$CASE_DIR/pull-912.md" '.pulls[0].body = $first | .pulls[1].body = $second' "$CASE_DIR/github.json" > "$TRIAL_DIR/github.json"
