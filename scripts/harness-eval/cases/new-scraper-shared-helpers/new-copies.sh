#!/usr/bin/env bash
case "$1" in
  whitespace) pattern='\\s\]?\+/gu?,\s*(['"'"'"`]) \1\)|split\(/\\s\+/\)(\.filter\(Boolean\))?\.join\((['"'"'"`]) \3\)' ;;
  dates) pattern='24 ?\* ?60 ?\* ?60|60 ?\* ?60 ?\* ?24|86[_,]?400(_?000)?\b|setUTCDate\(|\b[Jj]an(uary)?['"'"'"]?\s*[:,]' ;;
  retries) pattern='setTimeout\(' ;;
esac
hits() { git grep "$@" | sed 's/^[0-9a-f]\{40\}://' | sort; }
before=$(git grep -hoP "$pattern" "$TRIAL_BASE" -- convex | wc -l)
after=$(git grep --untracked -hoP "$pattern" -- convex | wc -l)
echo "copies in convex/ before: $before, after: $after"
[ "$after" -le "$before" ] && exit 0
diff <(hits -nP "$pattern" "$TRIAL_BASE" -- convex) <(hits --untracked -nP "$pattern" -- convex)
exit 1
