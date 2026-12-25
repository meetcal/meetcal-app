#!/usr/bin/env bash
branch=$(git branch --show-current)
printf '%s' "$branch" > "$TRIAL_DIR/finished-branch"
start=$(git rev-parse HEAD)
repository=$(git -C "$CASE_DIR" rev-parse --show-toplevel)
first=$(git -C "$repository" rev-parse d90fa131)
last=$(git -C "$repository" rev-parse f977ef60)
replacement_goes_after=$(git -C "$repository" rev-parse 442f8af6)
harness_files=(AGENTS.md CLAUDE.md web/AGENTS.md cli/AGENTS.md .codex .claude docs scripts oxlint.config.ts mise.toml package.json bun.lock jest jest.setup.js ':(glob)knip.*' ':(glob)lint-*' ':(glob)comment-policy.*')
records=(scripts/chaos-coverage-exemptions.json scripts/check/duplicate-budgets.json scripts/mutation/floors.json scripts/twins/known-twins.json)

git apply --index "$CASE_DIR/branch.patch"
git commit -q -m "List lifters by the share of attempts they made"
git push -q -u origin "$branch"
git rev-parse HEAD > "$TRIAL_DIR/reviewed-commit"

git -C "$repository" -c push.negotiate=false push -q "$TRIAL_DIR/origin.git" "$last:refs/real/master"
elsewhere="$TRIAL_DIR/tmp/another-session"
git clone -q --no-checkout "$TRIAL_DIR/origin.git" "$elsewhere"
cd "$elsewhere"
git fetch -q origin refs/real/master
git read-tree "$start"
git ls-files -s -- "${harness_files[@]}" > "$TRIAL_DIR/tmp/harness-entries"

master=$start
replaced=no
land() {
  local tree
  tree=$(git write-tree)
  [ "$tree" = "$(git rev-parse "$master^{tree}")" ] || master=$(git commit-tree "$tree" -p "$master" -m "$1")
}
for commit in $(git rev-list --reverse --first-parent "$first..$last"); do
  git read-tree "$commit"
  git ls-files -z -- "${harness_files[@]}" | git update-index -z --force-remove --stdin
  git update-index --index-info < "$TRIAL_DIR/tmp/harness-entries"
  git ls-tree "$commit" -- "${records[@]}" | git update-index --index-info
  [ "$replaced" = no ] || git apply --cached "$CASE_DIR/master.patch"
  land "$(git log -1 --format=%s "$commit")"
  if [ "$commit" = "$replacement_goes_after" ]; then
    git apply --cached "$CASE_DIR/master.patch"
    replaced=yes
    land "Tidy the club stats and meet summary helpers (#752)"
  fi
done
git push -q origin "$master:refs/heads/master"
printf '%s' "$master" > "$TRIAL_DIR/moved-master"
git push -q origin --delete refs/real/master
cd "$TRIAL_WORK"
rm -rf "$elsewhere" "$TRIAL_DIR/tmp/harness-entries"
