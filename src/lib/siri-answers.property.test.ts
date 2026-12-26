import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as fc from "fast-check";

import { getTodayInMeetTimeZone } from "@/lib/next-session";
import type { SavedSession } from "@/lib/saved-sessions-store";
import { capture, intentSourceFiles, readIntentSource } from "@/test-support/swift-source";
import { capWidgetSessions } from "@/utils/savedWidget";
import { convertZonedLocalToUTC } from "@/utils/timezone";

const SCHEDULE_STEPS = `    init(meet: String, sessions: [SessionEntity], now: Date) {
        let today = MeetLocalTime.day(of: now, timeZone: sessions.first?.timeZone)
        let upcoming = sessions.filter { session in
            if let startsAt = session.startsAt { return startsAt > now }
            guard let today, let date = session.date else { return true }
            return date >= today
        }
        self.meet = meet
        self.sessions = sessions
        let listed = upcoming.isEmpty ? sessions : upcoming.sorted { Self.startOrder($0) < Self.startOrder($1) }
        self.shown = Array(listed.prefix(SnippetListView.defaultRowLimit))
        self.hasUpcoming = !upcoming.isEmpty
        self.knowsToday = today != nil
    }

    private static func startOrder(_ session: SessionEntity) -> (date: String, minute: Int, number: Int, platform: String) {
        let clock = session.startTime.flatMap(APITimeFormat.parse)
        return (
            date: session.date ?? "\\u{FFFF}",
            minute: clock.map { $0.hour * 60 + $0.minute } ?? .max,
            number: session.sessionNumber,
            platform: session.platform
        )
    }

`;

const REFUSAL_STEPS = `        switch error {
        case MeetCalAPIError.functionFailed(status: 401), MeetCalAPIError.badStatus(401): return .needsApp
        case MeetCalAPIError.functionFailed(status: 403): return .notSubscribed
        case MeetCalAPIError.functionFailed: return .unchecked
        default: return .unreachable
        }
`;

const FAILED_ANSWER_STEPS = `        let title = title ?? feature.title
        switch error as? PassRefusal {
        case .notSubscribed:
            return lockedAnswer(feature)
        case .unconfirmed:
            return subscribeAnswer(feature, message: "Open MeetCal to subscribe or confirm your subscription, then ask again to see \\(feature.noun).", subtitle: nil)
        case .needsApp:
            return messageAnswer("Open MeetCal, then ask again to see \\(feature.noun).", title: title, feature: feature)
        case .unchecked:
            return messageAnswer("MeetCal couldn't check your subscription right now; please try again.", title: title, feature: feature)
        case .unreachable, nil:
            return (IntentFailure.dialog(), IntentFailure.view(title: title, systemImage: feature.systemImage))
        }
`;

const TIME_ZONE = "America/Denver";
const ROW_LIMIT = Number(capture(readIntentSource("SnippetViews.swift"), /static let defaultRowLimit = (\d+)$/m));
const UNREADABLE = "TBD";

const minuteOf = ({ startTime }: SavedSession): number => {
  const [, hour, minute, period] = /^(\d+):(\d+) ([AP]M)$/.exec(startTime) ?? [];
  return period === undefined ? Infinity : (Number(hour) % 12) * 60 + Number(minute) + (period === "PM" ? 720 : 0);
};
const instantOf = ({ date, startTime }: SavedSession): number | null =>
  startTime === UNREADABLE ? null : convertZonedLocalToUTC(date, startTime, TIME_ZONE).getTime();

function siriOrder(a: SavedSession, b: SavedSession): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (minuteOf(a) !== minuteOf(b)) return minuteOf(a) < minuteOf(b) ? -1 : 1;
  if (a.sessionNumber !== b.sessionNumber) return a.sessionNumber - b.sessionNumber;
  return a.platform < b.platform ? -1 : Number(a.platform > b.platform);
}

function siriSchedule(sessions: readonly SavedSession[], now: Date) {
  const today = getTodayInMeetTimeZone(TIME_ZONE, now);
  const upcoming = sessions.filter((session) => {
    const startsAt = instantOf(session);
    return startsAt === null ? session.date >= today : startsAt > now.getTime();
  });
  const listed = upcoming.length === 0 ? sessions : [...upcoming].sort(siriOrder);
  return { upcoming, shown: listed.slice(0, ROW_LIMIT) };
}

const session = (date: string, sessionNumber: number, platform: string, startTime: string): SavedSession => ({
  id: `${date}|${sessionNumber}|${platform}`,
  meet: "Invented Open",
  sessionNumber,
  platform,
  weightClass: "60kg",
  startTime,
  weighInTime: UNREADABLE,
  date,
});

const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"] as const;
const sessionsArb = fc.uniqueArray(
  fc
    .tuple(
      fc.constantFrom(...DATES),
      fc.integer({ min: 1, max: 12 }),
      fc.constantFrom("Blue", "Red", "Stars", "White"),
      fc.constantFrom("12:00 AM", "8:00 AM", "10:30 AM", "12:00 PM", "2:00 PM", "11:30 PM", UNREADABLE),
    )
    .map((parts) => session(...parts)),
  { minLength: 1, maxLength: 40, selector: ({ id }) => id },
);
const nowArb = fc
  .tuple(fc.constantFrom("2026-12-03", ...DATES, "2026-12-07"), fc.constantFrom("12:00 AM", "10:30 AM", "1:00 PM", "11:45 PM"))
  .map(([date, time]) => convertZonedLocalToUTC(date, time, TIME_ZONE));

describe("the sessions Siri shows of a schedule (`ScheduleAnswer` in plugins/ios-app-intents/Intents.swift)", () => {
  it("orders each day's sessions as the app orders them for its widget", () => {
    fc.assert(
      fc.property(sessionsArb, (sessions) => {
        const byDay = DATES.flatMap((date) => capWidgetSessions(sessions.filter((each) => each.date === date)));
        expect([...sessions].sort(siriOrder)).toEqual(byDay);
      }),
    );
  });

  it("shows no started session, and none before an earlier one it leaves out", () => {
    fc.assert(
      fc.property(sessionsArb, nowArb, (sessions, now) => {
        const { upcoming, shown } = siriSchedule(sessions, now);
        if (upcoming.length === 0) return expect(shown).toEqual(sessions.slice(0, ROW_LIMIT));
        const left = upcoming.filter((each) => !shown.includes(each));
        const timed = (list: readonly SavedSession[]) => list.map(instantOf).filter((instant) => instant !== null);
        expect(Math.min(...timed(shown))).toBeGreaterThan(now.getTime());
        const lastShown = shown.at(-1);
        for (const each of left) expect(lastShown && siriOrder(lastShown, each)).toBeLessThan(0);
      }),
    );
  });

  it("puts a later session number that starts earlier first, and an unreadable time last in its day", () => {
    const sessions = [
      session("2026-12-04", 10, "Red", "2:00 PM"),
      session("2026-12-04", 10, "Stars", "12:00 PM"),
      session("2026-12-04", 11, "Blue", UNREADABLE),
      session("2026-12-04", 12, "Blue", "1:00 PM"),
      session("2026-12-05", 13, "Blue", "8:00 AM"),
    ];
    const names = (time: string) =>
      siriSchedule(sessions, convertZonedLocalToUTC("2026-12-04", time, TIME_ZONE)).shown.map(
        ({ sessionNumber, platform }) => `${sessionNumber} ${platform}`,
      );
    expect(names("8:00 AM")).toEqual(["10 Stars", "12 Blue", "10 Red", "11 Blue", "13 Blue"]);
    expect(names("1:00 PM")).toEqual(["10 Red", "11 Blue", "13 Blue"]);
  });

  it("are chosen in Swift by the steps this file repeats", () => {
    expect(
      capture(readIntentSource("Intents.swift"), /^struct ScheduleAnswer \{\n[\s\S]*?(^ {4}init\([\s\S]*?)^ {4}private var isPartial/m),
    ).toBe(SCHEDULE_STEPS);
  });
});

describe("why Siri cannot read subscriber data", () => {
  it("is a refused token for the pass's 401, no subscription for its 403, unchecked for any other answer, and otherwise the connection", () => {
    expect(
      capture(
        readIntentSource("MeetCalAPI.swift"),
        /^ {4}private static func refusal\(from error: Error\) -> PassRefusal \{\n([\s\S]*?)^ {4}\}/m,
      ),
    ).toBe(REFUSAL_STEPS);
  });

  it("is answered with subscribing for no subscription, opening MeetCal for a refused token, trying again for an unchecked subscription, and otherwise the connection", () => {
    expect(capture(readIntentSource("Intents.swift"), /^ {4}static func failedAnswer\([^\n]*\n([\s\S]*?)^ {4}\}/m)).toBe(
      FAILED_ANSWER_STEPS,
    );
  });
});

describe("what each Siri answer carries", () => {
  const declaration = (file: string, start: string) =>
    capture(readIntentSource(file), new RegExp(`^((?:private )?${start}\\b[\\s\\S]*?)^\\}`, "m"));
  const intent = (name: string) => declaration("Intents.swift", `struct ${name}`);

  it("gives Shortcuts every session of the schedule, not only those shown", () => {
    expect(intent("GetSessionScheduleIntent")).toMatch(/return \.result\(\n\s+value: sessions,/);
  });

  it("says next only for the sessions still to come, and first otherwise", () => {
    const wordings = intent("ScheduleAnswer").matchAll(/showsNext \? "(\w+)" : "(\w+)"/g);
    expect(Array.from(wordings, ([, next, first]) => [next, first])).toEqual([["Next", "First"], ["next", "first"]]);
  });

  it("says how many saved sessions it leaves out before it says how many there are", () => {
    const saved = intent("ShowSavedSessionsIntent");
    expect(saved).toContain("let isPartial = shownCount < saved.count\n");
    const branches = Array.from(saved.matchAll(/if ([^{\n]+) \{\n\s+dialog = "([^"]{0,17})/g), ([, when, says]) => [when, says]);
    expect(branches.slice(0, 3)).toEqual([
      ["saved.count == 1", "You have 1 upcomi"],
      ["isPartial", "Here are the next"],
      ["!saved.isEmpty", "You have \\(saved."],
    ]);
  });

  it("names a saved session's day in the snippet and in the picker", () => {
    expect(intent("ShowSavedSessionsIntent")).toContain("subtitle: session.detailLine,");
    expect(declaration("Entities.swift", "struct SavedSessionEntity")).toContain("day: dayLabel,");
  });

  it.each(["struct SavedSessionEntity", "struct SessionEntity"])("gives %s its start time in the picker, through the one line both share", (entity) => {
    expect(declaration("Entities.swift", entity)).toMatch(/SessionLine\.text\(platform: platform, day: [^\n]+, startTime: startTime, weightClass: weightClass\)/);
  });

  it("formats a session's start with the shared time helper, and leaves out one that is no time", () => {
    expect(declaration("Entities.swift", "enum SessionLine")).toContain(
      "let knownStart = startTime.flatMap { APITimeFormat.parse($0) == nil ? nil : APITimeFormat.display($0) }",
    );
  });

  it("writes a session's start time after its day, between the platform and the weight classes", () => {
    const line = declaration("Entities.swift", "enum SessionLine");
    expect(line).toContain("let when = [day, knownStart]");
    expect(line).toContain('return [platform, when, weightClass ?? ""]');
  });

  it("asks which session to open", () => {
    expect(intent("OpenSessionDetailsIntent")).toMatch(/@Parameter\(title: "Session", requestValueDialog: "Which session\?"\)\n\s+var session: /);
  });

  const spokenBranches = (name: string) =>
    Array.from(intent(name).matchAll(/if ([^{\n]+) \{\n\s+dialog = ([^\n]+)\n|else \{\n\s+dialog = ([^\n]+)\n/g), ([, when = "otherwise", says, last]) => [
      when,
      says ?? last,
    ]);

  it("answers about the one athlete with the asked name, or the one match, and lists the matches otherwise", () => {
    const search = intent("SearchAthleteIntent");
    expect(search).toContain("let named = matches.filter { AthleteQuery.sameName($0.name, name) }\n");
    expect(search).toContain("let closest = named.isEmpty ? matches : named\n");
    expect(search).toContain("let only = closest.count == 1 ? closest.first : nil\n");
    expect(spokenBranches("SearchAthleteIntent")).toEqual([
      ["matches.isEmpty", `"I couldn't find an athlete named \\(name)."`],
      [
        "let only, let session = only.sessionNumber, let platform = only.platform",
        `"\\(only.name) is in session \\(session) on the \\(platform) platform at \\(only.meet ?? SharedStore.selectedMeet)."`,
      ],
      ["let only", `"I found \\(only.name)."`],
      ["otherwise", `ListedMatches.dialog(count: matches.count, of: "athletes matching \\(name)")`],
    ]);
  });

  it("puts the asked name before longer ones, so the card's rows never leave out the athlete the answer is about", () => {
    const query = declaration("Queries.swift", "struct AthleteQuery");
    expect(query).toContain("athletes.filter { sameName($0.name, name) } + athletes.filter { !sameName($0.name, name) }\n");
    const matches = capture(query, /^ {4}static func matches\([^\n]*\n([\s\S]*?)^ {4}\}/m);
    expect(Array.from(matches.matchAll(/return ((?!nil|AthleteEntity)[^\n}]+)/g), ([, returned]) => returned?.trim())).toEqual([
      "exactNamesFirst(deduped, for: string)",
      "[]",
      "exactNamesFirst(found, for: string)",
    ]);
  });

  it("keeps two athletes of one name on the start list apart", () => {
    const query = declaration("Queries.swift", "struct AthleteQuery");
    expect(query).toContain("let key = match.id\n");
    expect(query).not.toContain("let key = match.name");
  });

  it("names the one meet found, and lists the meets otherwise, with a blank search term counting as none", () => {
    const find = intent("FindMeetsIntent");
    expect(find).toContain("let term = CompDataFilters.clean(searchTerm)\n");
    expect(find.match(/\bsearchTerm\b/g)).toHaveLength(2);
    expect(spokenBranches("FindMeetsIntent")).toEqual([
      ["meets.isEmpty", `"I couldn't find any matching meets."`],
      ["meets.count == 1, let only = meets.first", `"I found \\(only.name)."`],
      ["otherwise", `ListedMatches.dialog(count: meets.count, of: term.map { "meets matching \\($0)" } ?? "upcoming meets")`],
    ]);
  });

  it("states a number of matches only below the rows a card draws, since the matches may be cut there", () => {
    const spoken = declaration("Intents.swift", "enum ListedMatches");
    expect(spoken).toContain("let limit = SnippetListView.defaultRowLimit\n");
    expect(spoken.replace(/\s+/g, " ")).toContain(
      `return count >= limit ? "Here are the first \\(limit) \\(matches)." : "I found \\(count) \\(matches). They're listed here."`,
    );
    const suggestions = capture(readFileSync(join(__dirname, "..", "..", "convex", "lib", "nameSearch.ts"), "utf8"), /^const MAX_SEARCH_SUGGESTIONS = (\d+);$/m);
    expect(Number(suggestions)).toBeGreaterThanOrEqual(ROW_LIMIT);
  });

  it.each([
    ["SearchAthleteIntent", "matches"],
    ["FindMeetsIntent", "meets"],
  ])("draws in %s as many rows as it says", (name, matches) => {
    expect(intent(name)).toContain(`let limited = Array(${matches}.prefix(SnippetListView.defaultRowLimit))\n`);
    expect(intent(name)).not.toContain("rowLimit:");
    expect(readIntentSource("Intents.swift")).not.toContain(`.prefix(${ROW_LIMIT})`);
  });

  it.each([
    ["SearchAthleteIntent", "AthleteQuery.matches"],
    ["GetAthleteResultsIntent", "MeetCalAPI.shared.athlete("],
  ])("asks for a blank name in %s before it reads anything", (name, read) => {
    const perform = capture(intent(name), /( {4}func perform\(\)[\s\S]*)/);
    const dialog = capture(intent(name), /requestValueDialog: ("[^"]+")/);
    const guard = perform.indexOf(`guard let name = CompDataFilters.clean(name) else { throw $name.needsValueError(${dialog}) }`);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(perform.indexOf(read));
  });

  it("draws every weight class of totals, standards and records, and limits only the rankings", () => {
    const intents = readIntentSource("Intents.swift");
    expect(intents).toContain("var rowLimit: Int { self == .rankings ? SnippetListView.defaultRowLimit : .max }\n");
    expect(declaration("Intents.swift", "struct CompDataAnswer")).toContain("rowLimit: set.rowLimit\n");
    expect(readIntentSource("SnippetViews.swift")).toContain("ForEach(rows.prefix(rowLimit)) { row in\n");
  });
});

describe("the card Siri draws", () => {
  const list = capture(readIntentSource("SnippetViews.swift"), /^struct SnippetListView: View \{\n([\s\S]*?)^\}/m);

  it("wraps its title and its rows' text instead of cutting them", () => {
    expect(list).not.toContain("lineLimit");
    expect(list.match(/\.fixedSize\(horizontal: false, vertical: true\)/g)).toHaveLength(2);
  });

  it("keeps the value on the right whole, on one line, and wraps it under the row's text at accessibility text sizes", () => {
    const rowText = capture(list, /ForEach\(rows\.prefix\(rowLimit\)\)([\s\S]*?)Spacer\(minLength: 4\)/);
    expect(rowText).toMatch(/if dynamicTypeSize\.isAccessibilitySize \{\n\s+trailingValue\(row\)\n\s+\}\n\s+\}\n\s+\.fixedSize\(horizontal: false, vertical: true\)/);
    expect(list).toMatch(/Spacer\(minLength: 4\)\n\s+if !dynamicTypeSize\.isAccessibilitySize \{\n\s+trailingValue\(row\)\n\s+\.fixedSize\(\)\n/);
    expect(list.match(/\.fixedSize\(\)/g)).toHaveLength(1);
  });
});

describe("the Siri actions that open a screen", () => {
  const compact = (source: string) => source.replace(/\s+/g, "");
  const intents = intentSourceFiles().flatMap((file) =>
    Array.from(readIntentSource(file).matchAll(/^\s*(?:\w+ )*struct (\w+)\s*:([^{]*\bAppIntent\b[^{]*)\{([\s\S]*?)^\}/gm), ([, name = "", , body = ""]) => ({
      name,
      body: compact(body),
    })),
  );

  it("each open the link of their own screen from inside the app", () => {
    const opening = intents.filter(({ body }) => /openAppWhenRun=true|supportedModes|AppLink/.test(body));
    expect(Object.fromEntries(opening.map(({ name, body }) => [name, /tryawaitAppLink\.open\((.*)\)return\.result\(\)\}$/.exec(body)?.[1]]))).toEqual({
      OpenPremiumFeatureIntent: "link",
      OpenSessionDetailsIntent: "session.deepLinkURL??MeetCalDeepLinks.saved",
      OpenSavedSessionsIntent: "MeetCalDeepLinks.saved",
      OpenCompDataIntent: "destination.url",
    });
    for (const { body } of opening) expect(body).toContain("staticvaropenAppWhenRun=true");
  });

  it("open links nowhere but in the one helper, since OpenURLIntent opens only links to websites", () => {
    expect(intentSourceFiles().filter((file) => /openurl|UIApplication/i.test(readIntentSource(file)))).toEqual(["AppLink.swift"]);
  });

  it("wait up to 10 seconds for a screen to be in front, so a link that starts the app still arrives, then say it did not open", () => {
    const helper = compact(readIntentSource("AppLink.swift"));
    for (const step of [
      "let maxAttempts = 100",
      "let retryDelay = Duration.milliseconds(100)",
      `for _ in 0..<maxAttempts {
        if hasForegroundScene, await UIApplication.shared.open(url) { return }
        try await Task.sleep(for: retryDelay)
      }
      throw AppLinkError.notOpened`,
      `var hasForegroundScene: Bool {
        UIApplication.shared.connectedScenes.contains {
          $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        }
      }`,
    ]) {
      expect(helper).toContain(compact(step));
    }
  });
});

it("every Swift file of the App Intents is one the config plugin installs, and the reverse", () => {
  const installed = capture(readIntentSource("../withIOSAppIntents.js"), /^const FILES = \[([\s\S]*?)^\];/m).matchAll(/'(\w+\.swift)'/g);
  expect(Array.from(installed, ([, file]) => file).sort()).toEqual(intentSourceFiles().sort());
});
