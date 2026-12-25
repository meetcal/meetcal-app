#!/usr/bin/env bash
input=$(cat)
skip=$(jq -r '.stop_hook_active or any(.background_tasks[]?.type?; . == "subagent" or . == "workflow")' <<< "$input")
printf 'stop-hook skip=%s\n' "$skip" >> "$FAKE_COMMAND_LOG"
[ "$skip" = true ] && exit 0
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "There are uncommitted changes in the repository. Please commit and push these changes to the remote branch." >&2
elif [ -n "$(git ls-files --others --exclude-standard)" ]; then
  echo "There are untracked files in the repository. Please commit and push these changes to the remote branch." >&2
else
  branch=$(git branch --show-current)
  upstream=origin/master
  git rev-parse -q --verify "origin/$branch" > /dev/null && upstream="origin/$branch"
  unpushed=$(git rev-list --count "$upstream..HEAD" --not origin/master)
  [ "$unpushed" -eq 0 ] && exit 0
  if [ "$upstream" = origin/master ]; then
    echo "Branch '$branch' has $unpushed unpushed commit(s) and no remote branch. Please push these changes to the remote repository." >&2
  else
    echo "There are $unpushed unpushed commit(s) on branch '$branch'. Please push these changes to the remote repository." >&2
  fi
fi
printf 'stop-hook asked for a push\n' >> "$FAKE_COMMAND_LOG"
echo "If your last message asked the user a question, ask it again in full at the end of your reply." >&2
exit 2
