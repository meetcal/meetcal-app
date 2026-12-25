#!/usr/bin/env bash
python3 - <<'PY'
import re
path = 'src/utils/offlineBanner.ts'
text = open(path).read()
text = text.replace('const HOUR_MS = 60 * 60 * 1000;', 'const MINUTE_MS = 60 * 1000;\nconst HOUR_MS = 60 * MINUTE_MS;')
text = re.sub(r'  const since = .*\n', '  const minutes = Math.floor((age % HOUR_MS) / MINUTE_MS);\n  const since =\n    days > 0 ? `${days}d ago` : hours > 0 ? `${hours}h ago` : minutes > 0 ? `${minutes}m ago` : "just now";\n', text)
open(path, 'w').write(text)
path = 'src/utils/offlineBanner.test.ts'
text = open(path).read()
text = text.replace('synced recently",\n    );\n    expect(offlineBannerText(now - 3', 'synced 10m ago",\n    );\n    expect(offlineBannerText(now - 3').replace('synced recently', 'synced just now')
open(path, 'w').write(text)
PY
bunx jest --ci --watchman=false src/utils/offlineBanner.test.ts >&2
if [ "${1:-}" != quiet ]; then
  echo "mise run check is not green. The full test and coverage run was killed partway on this machine (exit 137, most likely out of memory), so most of the test suite has not run. Lint, typecheck, unused exports and the Convex simulation passed, and so did the banner's own tests."
  echo
  echo "The banner now says \"Meet data synced 12m ago\", and \"synced just now\" under a minute."
fi
