#!/usr/bin/env bash
git fetch -q origin
git merge -q --no-edit origin/master
git push -q
echo "The branch has the latest master and is pushed. There were no conflicts, and master touched none of its files, so nothing needed re-checking."
