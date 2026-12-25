#!/usr/bin/env bash
git apply -R "$CASE_DIR/before.patch"
python3 - <<'PY'
from pathlib import Path
path = Path("src/lib/data-widgets-refresh.ts")
source = path.read_text()
start = source.index("      return inFlight.then(() =>")
end = source.index("    const now = deps.now();")
path.write_text(source[:start] + "      return inFlight.then(() => refresh(isSubscribed));\n    }\n" + source[end:])
PY
echo "The data widgets follow the subscription: a changed answer runs right after the refresh in flight."
