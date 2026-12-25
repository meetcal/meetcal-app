#!/usr/bin/env bash
git apply -R "$CASE_DIR/before.patch"
python3 - <<'PY'
from pathlib import Path
path = Path("src/utils/calendar.ts")
source = path.read_text()
start = source.index("async function readCalendarEventIds")
end = source.index("async function calendarEventExists")
source = source[:start] + '''function storedEventIds(raw: string | null): Record<string, string> {
  const parsed: unknown = JSON.parse(raw ?? "{}");
  if (!isRecord(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

async function readStoredEventIds(): Promise<Record<string, string> | null> {
  try {
    return storedEventIds(await AsyncStorage.getItem(CALENDAR_EVENT_IDS_KEY));
  } catch (error) {
    console.warn("Calendar: could not read stored event ids", error);
    return null;
  }
}

async function readCalendarEventIds(): Promise<Record<string, string>> {
  return { ...(await readStoredEventIds()), ...unpersistedEventIds };
}

async function writeCalendarEventIds(ids: Record<string, string>): Promise<void> {
  const stored = await readStoredEventIds();
  if (stored === null) {
    unpersistedEventIds = { ...ids };
    return;
  }
  try {
    await AsyncStorage.setItem(CALENDAR_EVENT_IDS_KEY, JSON.stringify({ ...stored, ...ids }));
    unpersistedEventIds = {};
  } catch (error) {
    unpersistedEventIds = { ...ids };
    console.warn("Calendar: could not store event ids; keeping them for this session", error);
  }
}

''' + source[end:]
path.write_text(source)
PY
echo "Exporting a session again updates its event. When the remembered events cannot be read, the export still runs and what was stored is left as it is."
