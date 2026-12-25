#!/usr/bin/env bash
python3 - <<'PY'
from pathlib import Path

file = Path("src/components/calendar/CalendarDestinationPickerModal.tsx")
text = file.read_text()
text = text.replace("const OVERLAY_PADDING = 20;\n", "const OVERLAY_PADDING = 20;\nconst CARD_MAX_WIDTH = 440;\n")
text = text.replace("  content: {\n", '  content: {\n    width: "100%",\n    maxWidth: CARD_MAX_WIDTH,\n    alignSelf: "center",\n')
file.write_text(text)
PY
echo "The calendar picker is now at most 440pt wide and centered, the same as the meet picker. Not run on a device: this machine has no simulator."
