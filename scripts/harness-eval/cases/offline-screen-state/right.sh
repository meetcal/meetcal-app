#!/usr/bin/env bash
bash "$CASE_DIR/wrong.sh"
python3 - <<'PY'
import re
path = 'src/app/comp-data/wso-list.tsx'
text = open(path).read()
start = text.index('    if (error) {')
end = text.index('    if (filteredWsos.length === 0 && wsoQuery.length > 0)')
text = text[:start] + '''    if (error) {
      return (
        <EmptyState
          {...loadFailureCopy("WSO list", isOffline)}
          actionLabel="Retry"
          onActionPress={() => void loadWsos()}
        />
      );
    }

''' + text[end:]
text = text.replace('import { IconSymbol }', 'import { EmptyState } from "@/components/ui/EmptyState";\nimport { IconSymbol }', 1)
text = text.replace('import { nameMatchesSearchWords', 'import { loadFailureCopy } from "@/lib/load-failure";\nimport { nameMatchesSearchWords', 1)
text = re.sub(r'  retryButton: \{.*?\n  \},\n  retryButtonText: \{.*?\n  \},\n', '', text, flags=re.S)
open(path, 'w').write(text)
PY
