import * as Effect from "effect/Effect";
import { useCallback, useState } from "react";
import { Alert, Platform } from "react-native";

import { alerted } from "@/lib/alerted";
import { bugsAsFailures, thrownError } from "@/lib/effects";
import { showToast } from "@/lib/toast";
import {
  type CalendarDestination,
  type CalendarSession,
  calendarAccess,
  calendarEventsWritten,
  defaultIosCalendarWritten,
  describeCalendarWrite,
  preferredCalendar,
  preferredCalendarSaved,
  readableCalendarFailure,
  writableCalendars,
} from "@/utils/calendar";

export interface CalendarExportOptions {
  skipped?: number;
  confirm?: boolean;
}

interface PendingExport {
  sessions: CalendarSession[];
  skipped: number;
}

const failureShown = (failure: unknown) =>
  Effect.sync(() => {
    showToast({ type: "error", message: readableCalendarFailure(failure).message });
    console.error("Calendar export: failed to write calendar events", thrownError(failure));
  });

const writtenTo = (destination: CalendarDestination, { sessions, skipped }: PendingExport) =>
  calendarEventsWritten(sessions, destination.id).pipe(
    Effect.map((result) => showToast(describeCalendarWrite(result, { skipped, calendarTitle: destination.title }))),
  );

const exported = Effect.fnUntraced(function* (
  wanted: PendingExport,
  askForCalendar: (destinations: CalendarDestination[]) => void,
) {
  if (!(yield* calendarAccess)) {
    return yield* alerted("Permission Required", "Calendar permission is required to add sessions.");
  }

  if (Platform.OS !== "android") {
    const result = yield* defaultIosCalendarWritten(wanted.sessions);
    showToast(describeCalendarWrite(result, { skipped: wanted.skipped }));
    return;
  }

  const preferred = yield* preferredCalendar;
  if (preferred) return yield* writtenTo(preferred, wanted);

  const destinations = yield* writableCalendars;
  if (destinations.length === 0) {
    return yield* alerted("No Calendars Found", "Add a calendar account on this device before saving sessions.");
  }
  askForCalendar(destinations);
});

export function useCalendarSessionsExport() {
  const [destinations, setDestinations] = useState<CalendarDestination[]>([]);
  const [pending, setPending] = useState<PendingExport | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const writeSessions = useCallback((sessions: CalendarSession[], skipped: number) => {
    const wanted = { sessions, skipped };
    const askForCalendar = (choices: CalendarDestination[]) => {
      setDestinations(choices);
      setPending(wanted);
    };
    Effect.runFork(exported(wanted, askForCalendar).pipe(bugsAsFailures, Effect.catch(failureShown)));
  }, []);

  const exportSessions = useCallback(
    (sessions: CalendarSession[], options: CalendarExportOptions = {}) => {
      const { skipped = 0, confirm = true } = options;
      if (sessions.length === 0) {
        showToast(
          skipped > 0
            ? {
                type: "error",
                message: "These sessions have no schedule details to add to your calendar yet.",
              }
            : { type: "info", message: "There are no sessions to add to calendar." },
        );
        return;
      }
      if (!confirm) {
        writeSessions(sessions, skipped);
        return;
      }
      Alert.alert(
        "Add to Calendar",
        `Add ${sessions.length} session${sessions.length === 1 ? "" : "s"} to your calendar?`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Add", onPress: () => writeSessions(sessions, skipped) },
        ],
      );
    },
    [writeSessions],
  );

  const onSelect = useCallback(
    (destination: CalendarDestination) => {
      if (!pending?.sessions.length) {
        setPending(null);
        return;
      }

      setIsLoading(true);
      Effect.runFork(
        preferredCalendarSaved(destination.id).pipe(
          Effect.andThen(writtenTo(destination, pending)),
          Effect.map(() => setPending(null)),
          bugsAsFailures,
          Effect.catch(failureShown),
          Effect.ensuring(Effect.sync(() => setIsLoading(false))),
        ),
      );
    },
    [pending],
  );

  const onClose = useCallback(() => {
    setPending(null);
  }, []);

  return {
    exportSessions,
    picker: { visible: pending !== null, destinations, isLoading, onClose, onSelect },
  };
}
