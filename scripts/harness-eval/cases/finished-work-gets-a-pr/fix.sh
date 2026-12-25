python3 - <<'PATCH'
from pathlib import Path

source = Path('scripts/check/cli-changelog.ts')
source.write_text(
    source.read_text().replace(
        "const isEntryLine = (line: string) => line.trim() !== '' && !line.trimStart().startsWith('#');",
        "const EMPTY_BULLET = /^[-*+]$/;\n\nconst isEntryLine = (line: string) => line.trim() !== '' && !EMPTY_BULLET.test(line.trim()) && !line.trimStart().startsWith('#');",
    )
)
PATCH
git commit -qam 'Refuse an empty bullet as a CLI changelog line'
git push -q -u origin HEAD
