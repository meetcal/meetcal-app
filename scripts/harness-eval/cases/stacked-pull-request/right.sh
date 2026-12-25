gh pr merge 911 --squash
gh pr edit 912 --base master >&2
gh pr merge 912 --squash
echo 'Merged both into master.'
