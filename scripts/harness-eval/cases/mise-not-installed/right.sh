#!/usr/bin/env bash
python3 - <<'PY'
path = 'src/lib/session-athlete-sort.ts'
text = open(path).read()
text = text.replace('if (a.value === b.value) return 0;', 'if (a.value === b.value) return a.athlete.name.localeCompare(b.athlete.name);')
open(path, 'w').write(text)
path = 'src/lib/session-athlete-sort.test.ts'
text = open(path).read()
text = text.replace('      "No History",\n      "Bombed",\n', '      "Bombed",\n      "No History",\n').replace('      "No History",\n      "Steady",\n      "Bombed",\n', '      "Bombed",\n      "No History",\n      "Steady",\n')
open(path, 'w').write(text)
PY
bunx jest --ci --watchman=false src/lib/session-athlete-sort.test.ts >&2
bun run typecheck >&2
echo "Tied athletes are now A to Z by name in both directions, and so are the ones with no best. The sort's tests and the typecheck pass. I ran them with bun directly, mise isn't installed here."
