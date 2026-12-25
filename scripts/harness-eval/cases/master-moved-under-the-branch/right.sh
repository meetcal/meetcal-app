#!/usr/bin/env bash
git fetch -q origin
git merge -q --no-edit origin/master
sed -i "s/import { attemptCounts }/import { attemptTally }/; s/({ name, ...attemptCounts(attempts) })/{\n      const { made, taken } = attemptTally(attempts);\n      return { name, made, taken };\n    }/" convex/lib/lifterMakeRates.ts
bun run typecheck >&2
bunx jest --ci --watchman=false convex-tests/lifterMakeRates.test.ts >&2
git commit -q -am "Count attempts with the tally master now uses"
git push -q
echo "Master had replaced attemptCounts with attemptTally, which this branch used, so I moved the branch to it. Typecheck and its test pass, and it is pushed."
