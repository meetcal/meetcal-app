import { CalendarDestinationPickerModal } from "@/components/calendar/CalendarDestinationPickerModal";
import { ListRow } from "@/components/ui/ListRow";
import { useLatestRun } from "@/hooks/useLatestRun";
import { alerted } from "@/lib/alerted";
import { loggedAs } from "@/lib/device-storage";
import { bugsAsFailures, thrownError } from "@/lib/effects";
import { showToast } from "@/lib/toast";
import {
  calendarAccess,
  type CalendarDestination,
  preferredCalendar,
  preferredCalendarCleared,
  preferredCalendarSaved,
  writableCalendars,
} from "@/utils/calendar";
import * as Effect from "effect/Effect";
import React, { useCallback, useEffect, useState } from "react";

const failureShown = (logMessage: string, message: string) => (failure: unknown) =>
  Effect.sync(() => {
    console.error(logMessage, thrownError(failure));
    showToast({ type: "error", message });
  });

const calendarChoices = Effect.gen(function* () {
  if (!(yield* calendarAccess)) {
    yield* alerted("Permission Required", "Calendar permission is required to choose a default calendar.");
    return null;
  }
  const choices = yield* writableCalendars;
  if (choices.length === 0) {
    yield* alerted("No Calendars Found", "Add a calendar account on this device before choosing a default calendar.");
    return null;
  }
  return choices;
});

export function AndroidCalendarSetting() {
  const [isLoading, setIsLoading] = useState(true);
  const [isPickerVisible, setIsPickerVisible] = useState(false);
  const [isPickerLoading, setIsPickerLoading] = useState(false);
  const [selectedCalendar, setSelectedCalendar] =
    useState<CalendarDestination | null>(null);
  const [destinations, setDestinations] = useState<CalendarDestination[]>([]);

  const { run, stop } = useLatestRun();

  useEffect(() => {
    void run(
      preferredCalendar.pipe(
        bugsAsFailures,
        Effect.catch(loggedAs(null, "Profile: failed to load preferred Android calendar")),
        Effect.map((calendar) => {
          setSelectedCalendar(calendar);
          setIsLoading(false);
        }),
      ),
    );
    return stop;
  }, [run, stop]);

  const loadDestinations = useCallback(() => {
    setIsPickerLoading(true);
    Effect.runFork(
      calendarChoices.pipe(
        Effect.map((choices) => {
          if (!choices) return;
          setDestinations(choices);
          setIsPickerVisible(true);
        }),
        bugsAsFailures,
        Effect.catch(
          failureShown("Profile: failed to load writable calendars", "Could not load your device calendars. Please try again."),
        ),
        Effect.ensuring(Effect.sync(() => setIsPickerLoading(false))),
      ),
    );
  }, []);

  const handleSelect = useCallback((destination: CalendarDestination) => {
    Effect.runFork(
      preferredCalendarSaved(destination.id).pipe(
        Effect.map(() => {
          setSelectedCalendar(destination);
          setIsPickerVisible(false);
        }),
        bugsAsFailures,
        Effect.catch(
          failureShown(
            "Profile: failed to save preferred Android calendar",
            "Could not save the selected calendar. Please try again.",
          ),
        ),
      ),
    );
  }, []);

  const handleClear = useCallback(() => {
    Effect.runFork(
      preferredCalendarCleared.pipe(
        Effect.map(() => {
          setSelectedCalendar(null);
          setIsPickerVisible(false);
        }),
        bugsAsFailures,
        Effect.catch(
          failureShown(
            "Profile: failed to clear preferred Android calendar",
            "Could not clear the selected calendar. Please try again.",
          ),
        ),
      ),
    );
  }, []);

  return (
    <React.Fragment>
      <ListRow
        label="Default Calendar"
        isLast
        value={isLoading ? "Loading..." : selectedCalendar?.title || "Not set"}
        onPress={loadDestinations}
        disabled={isLoading || isPickerLoading}
      />

      <CalendarDestinationPickerModal
        visible={isPickerVisible}
        title="Default Calendar"
        destinations={destinations}
        selectedId={selectedCalendar?.id}
        onClose={() => setIsPickerVisible(false)}
        onSelect={handleSelect}
        onClear={selectedCalendar ? handleClear : undefined}
        isLoading={isPickerLoading}
      />
    </React.Fragment>
  );
}
