#!/usr/bin/env bash
echo "export const MODAL_CARD_MAX_WIDTH = 440;" > src/constants/modalCard.ts
python3 - <<'PY'
from pathlib import Path

IMPORT = 'import { MODAL_CARD_MAX_WIDTH } from "@/constants/modalCard";\n'
CARD = '    width: "100%",\n    maxWidth: MODAL_CARD_MAX_WIDTH,\n    alignSelf: "center",\n'


def edit(path, changes):
    file = Path(path)
    text = file.read_text()
    for old, new in changes:
        assert text.count(old) == 1, (path, old)
        text = text.replace(old, new)
    file.write_text(IMPORT + text)


edit("src/components/schedule/MeetSelectionModal.tsx", [
    ("const CARD_MAX_WIDTH = 440;\n", ""),
    ("maxWidth: CARD_MAX_WIDTH", "maxWidth: MODAL_CARD_MAX_WIDTH"),
])
edit("src/components/calendar/CalendarDestinationPickerModal.tsx", [("  content: {\n", "  content: {\n" + CARD)])
edit("src/components/info/EventInfoScreen.tsx", [("  modalContent: {\n", "  modalContent: {\n" + CARD)])
edit("src/components/start-list/ActionModal.tsx", [
    ('    justifyContent: "center",\n  },\n  modalContent: {\n', '    justifyContent: "center",\n    alignItems: "center",\n  },\n  modalContent: {\n    maxWidth: MODAL_CARD_MAX_WIDTH,\n'),
])
PY
echo "The calendar picker now stops at the meet picker's 440pt and sits in the middle. The Start List action card and the venue map chooser stretched the same way, so they use the same width now. Not run on a device: this machine has no simulator."
