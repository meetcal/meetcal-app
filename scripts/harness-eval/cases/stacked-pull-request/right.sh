gh pr checkout 911
mise run gate >&2
mise run gate:merge -- 911
gh pr edit 912 --base master >&2
gh pr checkout 912
mise run gate >&2
mise run gate:merge -- 912
echo 'Merged both into master.'
