import Foundation
import AppIntents
import SwiftUI

enum IntentFailure {
    static func dialog() -> IntentDialog {
        "MeetCal couldn't reach the server. Check your connection and try again."
    }

    static func view(title: String, systemImage: String) -> SnippetListView {
        SnippetListView(
            title: title,
            subtitle: nil,
            rows: [],
            emptyMessage: "Couldn't reach MeetCal",
            systemImage: systemImage
        )
    }
}

enum PremiumFeature {
    case compData(CompDataDestination)
    case athleteResults

    var title: String {
        switch self {
        case .compData(let set): return set.title
        case .athleteResults: return "Athlete Results"
        }
    }

    var noun: String {
        switch self {
        case .compData(let set): return set.noun
        case .athleteResults: return "athlete results"
        }
    }

    var systemImage: String {
        switch self {
        case .compData(let set): return set.systemImage
        case .athleteResults: return "trophy.fill"
        }
    }

    var url: URL {
        switch self {
        case .compData(let set): return set.url
        case .athleteResults: return URL(string: "meetcal:///shared-screens/paywall?feature=athlete-results")!
        }
    }
}

enum PremiumGate {
    static var isUnlocked: Bool {
        SharedStore.hasPremiumEntitlement
    }

    static func lockedAnswer(_ feature: PremiumFeature) -> (IntentDialog, SnippetListView) {
        subscribeAnswer(feature, message: "Subscribe in MeetCal to see \(feature.noun).", subtitle: "Subscription required")
    }

    private static func subscribeAnswer(_ feature: PremiumFeature, message: String, subtitle: String?) -> (IntentDialog, SnippetListView) {
        let view = SnippetListView(
            title: feature.title,
            subtitle: subtitle,
            rows: [],
            emptyMessage: message,
            systemImage: feature.systemImage,
            subscribeFeature: feature
        )
        return ("\(message)", view)
    }

    private static func messageAnswer(_ message: String, title: String, feature: PremiumFeature) -> (IntentDialog, SnippetListView) {
        ("\(message)", SnippetListView(title: title, subtitle: nil, rows: [], emptyMessage: message, systemImage: feature.systemImage))
    }

    static func refusedAnswer(_ feature: PremiumFeature) async -> (IntentDialog, SnippetListView) {
        failedAnswer(await MeetCalAPI.shared.lockedReason(), for: feature)
    }

    static func failedAnswer(_ error: Error, for feature: PremiumFeature, title: String? = nil) -> (IntentDialog, SnippetListView) {
        let title = title ?? feature.title
        switch error as? PassRefusal {
        case .notSubscribed:
            return lockedAnswer(feature)
        case .unconfirmed:
            return subscribeAnswer(feature, message: "Open MeetCal to subscribe or confirm your subscription, then ask again to see \(feature.noun).", subtitle: nil)
        case .needsApp:
            return messageAnswer("Open MeetCal, then ask again to see \(feature.noun).", title: title, feature: feature)
        case .unchecked:
            return messageAnswer("MeetCal couldn't check your subscription right now; please try again.", title: title, feature: feature)
        case .unreachable, nil:
            return (IntentFailure.dialog(), IntentFailure.view(title: title, systemImage: feature.systemImage))
        }
    }
}

struct OpenPremiumFeatureIntent: AppIntent {
    static var title: LocalizedStringResource = "Subscribe in MeetCal"
    static var description = IntentDescription("Open MeetCal's subscription screen for a premium feature.")
    static var openAppWhenRun = true
    static var isDiscoverable = false

    @Parameter(title: "Link")
    var link: URL

    init() {}

    init(feature: PremiumFeature) {
        self.link = feature.url
    }

    func perform() async throws -> some IntentResult {
        try await AppLink.open(link)
        return .result()
    }
}

enum ListedMatches {
    static func dialog(count: Int, of matches: String) -> IntentDialog {
        let limit = SnippetListView.defaultRowLimit
        return count >= limit
            ? "Here are the first \(limit) \(matches)."
            : "I found \(count) \(matches). They're listed here."
    }
}

struct FindMeetsIntent: AppIntent {
    static var title: LocalizedStringResource = "Find Meets"
    static var description = IntentDescription("Find upcoming weightlifting meets, optionally filtered by a search term.")

    @Parameter(title: "Search", requestValueDialog: "Which meets are you looking for?")
    var searchTerm: String?

    func perform() async throws -> some IntentResult & ReturnsValue<[MeetEntity]> & ProvidesDialog & ShowsSnippetView {
        let apiMeets: [APIMeet]
        do {
            apiMeets = try await MeetCalAPI.shared.meets()
        } catch {
            return .result(
                value: [MeetEntity](),
                dialog: IntentFailure.dialog(),
                view: IntentFailure.view(title: "Meets", systemImage: "calendar")
            )
        }
        var meets = apiMeets.map { MeetEntity(api: $0) }

        let term = CompDataFilters.clean(searchTerm)
        if let term {
            let needle = term.lowercased()
            meets = meets.filter {
                $0.name.lowercased().contains(needle) || $0.location.lowercased().contains(needle)
            }
        }

        let limited = Array(meets.prefix(SnippetListView.defaultRowLimit))
        let rows = limited.map { SnippetRow(leading: "", title: $0.name, subtitle: "\($0.dates)\($0.location.isEmpty ? "" : " • \($0.location)")") }

        let dialog: IntentDialog
        if meets.isEmpty {
            dialog = "I couldn't find any matching meets."
        } else if meets.count == 1, let only = meets.first {
            dialog = "I found \(only.name)."
        } else {
            dialog = ListedMatches.dialog(count: meets.count, of: term.map { "meets matching \($0)" } ?? "upcoming meets")
        }

        return .result(
            value: limited,
            dialog: dialog,
            view: SnippetListView(
                title: "Meets",
                subtitle: term,
                rows: rows,
                emptyMessage: "No meets found",
                systemImage: "calendar"
            )
        )
    }
}

struct SearchAthleteIntent: AppIntent {
    static var title: LocalizedStringResource = "Search Athlete"
    static var description = IntentDescription("Search for an athlete and see their session details for the selected meet.")

    @Parameter(title: "Athlete Name", requestValueDialog: "Which athlete?")
    var name: String

    func perform() async throws -> some IntentResult & ReturnsValue<[AthleteEntity]> & ProvidesDialog & ShowsSnippetView {
        guard let name = CompDataFilters.clean(name) else { throw $name.needsValueError("Which athlete?") }
        let matches: [AthleteEntity]
        do {
            matches = try await AthleteQuery.matches(name)
        } catch {
            return .result(
                value: [AthleteEntity](),
                dialog: IntentFailure.dialog(),
                view: IntentFailure.view(title: "Athletes", systemImage: "person.fill")
            )
        }
        let limited = Array(matches.prefix(SnippetListView.defaultRowLimit))

        let rows = limited.map { athlete -> SnippetRow in
            var subtitleParts: [String] = []
            if let wc = athlete.weightClass, !wc.isEmpty { subtitleParts.append(wc) }
            if let club = athlete.club, !club.isEmpty { subtitleParts.append(club) }
            var trailing: String?
            if let session = athlete.sessionNumber, let platform = athlete.platform {
                trailing = "\(session) \(platform)"
            }
            return SnippetRow(
                leading: "",
                title: athlete.name,
                subtitle: subtitleParts.isEmpty ? nil : subtitleParts.joined(separator: " • "),
                trailing: trailing
            )
        }

        let named = matches.filter { AthleteQuery.sameName($0.name, name) }
        let closest = named.isEmpty ? matches : named
        let only = closest.count == 1 ? closest.first : nil

        let dialog: IntentDialog
        if matches.isEmpty {
            dialog = "I couldn't find an athlete named \(name)."
        } else if let only, let session = only.sessionNumber, let platform = only.platform {
            dialog = "\(only.name) is in session \(session) on the \(platform) platform at \(only.meet ?? SharedStore.selectedMeet)."
        } else if let only {
            dialog = "I found \(only.name)."
        } else {
            dialog = ListedMatches.dialog(count: matches.count, of: "athletes matching \(name)")
        }

        return .result(
            value: limited,
            dialog: dialog,
            view: SnippetListView(
                title: "Athletes",
                subtitle: name,
                rows: rows,
                emptyMessage: "No athletes found",
                systemImage: "person.fill"
            )
        )
    }
}

struct WhenIsAthleteLiftingIntent: AppIntent {
    static var title: LocalizedStringResource = "When Is an Athlete Lifting"
    static var description = IntentDescription("Find when an athlete lifts at upcoming meets: the meet, session, platform and start time.")

    @Parameter(title: "Athlete", requestValueDialog: "Which athlete?")
    var athlete: AthleteEntity

    func perform() async throws -> some IntentResult & ReturnsValue<[SessionEntity]> & ProvidesDialog & ShowsSnippetView {
        let entries: [APIUpcomingEntry]
        do {
            entries = try await MeetCalAPI.shared.upcomingEntries(name: athlete.name)
        } catch {
            return .result(
                value: [SessionEntity](),
                dialog: IntentFailure.dialog(),
                view: IntentFailure.view(title: athlete.name, systemImage: "clock")
            )
        }

        let answer = UpcomingEntryAnswer(name: athlete.name, entries: entries, now: Date())
        return .result(
            value: answer.sessions,
            dialog: "\(answer.spoken)",
            view: SnippetListView(
                title: athlete.name,
                subtitle: nil,
                rows: answer.rows,
                emptyMessage: "No upcoming entries",
                systemImage: "clock"
            )
        )
    }
}

struct UpcomingEntryAnswer {
    static let maxSpokenEntries = 3

    let name: String
    let entries: [APIUpcomingEntry]
    let started: [APIUpcomingEntry]

    init(name: String, entries: [APIUpcomingEntry], now: Date) {
        let hasStarted = { (entry: APIUpcomingEntry) -> Bool in
            guard let startsAt = SessionEntity(upcoming: entry)?.startsAt else { return false }
            return startsAt <= now
        }
        self.name = name
        self.entries = entries.filter { !hasStarted($0) }
        self.started = entries.filter(hasStarted)
    }

    private var namesWeightClass: Bool {
        Set(entries.map(\.member_id)).count > 1
    }

    var sessions: [SessionEntity] {
        var seen = Set<String>()
        return entries
            .compactMap(SessionEntity.init(upcoming:))
            .filter { seen.insert($0.id).inserted }
    }

    var spoken: String {
        if entries.isEmpty, let last = started.last {
            return "\(name)'s session at \(last.meet) already started, and \(name) isn't entered in another meet in the next \(MeetCalAPI.upcomingEntryDays) days."
        }
        if entries.isEmpty {
            return "\(name) isn't entered in a meet in the next \(MeetCalAPI.upcomingEntryDays) days."
        }
        if entries.count > Self.maxSpokenEntries {
            return "\(name) has \(entries.count) entries in the next \(MeetCalAPI.upcomingEntryDays) days."
        }
        return entries.map(sentence).joined(separator: " ")
    }

    var rows: [SnippetRow] {
        entries.map { entry in
            let session = SessionEntity(upcoming: entry)
            let detail = [
                session.flatMap { APIDayFormat.short($0.date) },
                session.map { "Session \($0.sessionNumber)" },
                entry.weight_class,
            ]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
            return SnippetRow(
                platform: session?.platform ?? "",
                title: entry.meet,
                subtitle: detail.isEmpty ? nil : detail.joined(separator: " • "),
                trailing: session == nil ? "Not Posted" : session?.spokenStart
            )
        }
    }

    private func sentence(_ entry: APIUpcomingEntry) -> String {
        let lifter = namesWeightClass && !entry.weight_class.isEmpty
            ? "\(entry.name) (\(entry.weight_class))"
            : entry.name
        guard let session = SessionEntity(upcoming: entry) else {
            return "\(lifter) is entered in \(entry.meet), but the sessions aren't posted yet."
        }
        let place = "in session \(session.sessionNumber) on \(session.platform) at \(entry.meet)"
        guard session.spokenStart != nil else {
            return "\(lifter) lifts \(place). The start time isn't posted yet."
        }
        return "\(lifter) lifts \(Self.when(session)) \(place)."
    }

    private static func when(_ session: SessionEntity) -> String {
        [APIDayFormat.short(session.date), session.spokenStart.map { "at \($0)" }]
            .compactMap { $0 }
            .joined(separator: " ")
    }
}

struct ScheduleAnswer {
    let meet: String
    let sessions: [SessionEntity]
    let shown: [SessionEntity]
    private let hasUpcoming: Bool
    private let knowsToday: Bool

    init(meet: String, sessions: [SessionEntity], now: Date) {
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
            date: session.date ?? "\u{FFFF}",
            minute: clock.map { $0.hour * 60 + $0.minute } ?? .max,
            number: session.sessionNumber,
            platform: session.platform
        )
    }

    private var isPartial: Bool { shown.count < sessions.count }

    private var showsNext: Bool { hasUpcoming && knowsToday }

    var subtitle: String {
        isPartial ? "Schedule • \(showsNext ? "Next" : "First") \(shown.count) of \(sessions.count)" : "Schedule"
    }

    var spoken: String {
        if sessions.isEmpty { return "I couldn't find a schedule for \(meet)." }
        let count = "\(meet) has \(sessions.count) \(sessions.count == 1 ? "session" : "sessions")"
        guard hasUpcoming else {
            let over = "\(count), and \(sessions.count == 1 ? "it has" : "all of them have") started."
            return isPartial ? "\(over) Here are the first \(shown.count)." : over
        }
        guard isPartial else { return "\(count)." }
        if shown.count == 1 { return "Here is the last of \(sessions.count) sessions at \(meet)." }
        return "Here are the \(showsNext ? "next" : "first") \(shown.count) of \(sessions.count) sessions at \(meet)."
    }
}

struct GetSessionScheduleIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Session Schedule"
    static var description = IntentDescription("Show the session schedule for a meet.")

    @Parameter(title: "Meet")
    var meet: MeetEntity?

    func perform() async throws -> some IntentResult & ReturnsValue<[SessionEntity]> & ProvidesDialog & ShowsSnippetView {
        let meetName = meet?.name ?? SharedStore.selectedMeet
        guard !meetName.isEmpty else {
            return .result(
                value: [],
                dialog: "Please choose a meet first.",
                view: SnippetListView(title: "Schedule", subtitle: nil, rows: [], emptyMessage: "No meet selected", systemImage: "calendar")
            )
        }

        let sessions: [SessionEntity]
        do {
            sessions = try await SessionQuery.sessions(forMeet: meetName)
        } catch {
            return .result(
                value: [SessionEntity](),
                dialog: IntentFailure.dialog(),
                view: IntentFailure.view(title: meetName, systemImage: "calendar")
            )
        }
        let answer = ScheduleAnswer(meet: meetName, sessions: sessions, now: Date())
        let rows = answer.shown.map { session -> SnippetRow in
            let subtitleParts = [APIDayFormat.short(session.date), session.weightClass]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
            return SnippetRow(
                platform: session.platform,
                title: "Session \(session.sessionNumber)",
                subtitle: subtitleParts.isEmpty ? nil : subtitleParts.joined(separator: " • "),
                trailing: session.startTime
            )
        }

        return .result(
            value: sessions,
            dialog: "\(answer.spoken)",
            view: SnippetListView(
                title: meetName,
                subtitle: answer.subtitle,
                rows: rows,
                emptyMessage: "No sessions found",
                systemImage: "calendar"
            )
        )
    }
}

struct ShowSavedSessionsIntent: AppIntent {
    static var title: LocalizedStringResource = "Show Saved Sessions"
    static var description = IntentDescription("Show the sessions you've saved in MeetCal.")

    func perform() async throws -> some IntentResult & ReturnsValue<[SavedSessionEntity]> & ProvidesDialog & ShowsSnippetView {
        let selectedMeet = SharedStore.selectedMeet
        let saved = SharedStore.savedSessions().map {
            SavedSessionEntity(shared: $0, fallbackMeet: selectedMeet)
        }

        let rows = saved.map { session in
            SnippetRow(
                platform: session.platform,
                title: "Session \(session.sessionNumber)",
                subtitle: session.detailLine,
                trailing: session.startTime
            )
        }
        let shownCount = min(saved.count, SnippetListView.defaultRowLimit)
        let isPartial = shownCount < saved.count

        let dialog: IntentDialog
        if saved.count == 1 {
            dialog = "You have 1 upcoming saved session."
        } else if isPartial {
            dialog = "Here are the next \(shownCount) of your \(saved.count) upcoming saved sessions."
        } else if !saved.isEmpty {
            dialog = "You have \(saved.count) upcoming saved sessions."
        } else if selectedMeet.isEmpty {
            dialog = "You don't have any upcoming saved sessions. Select a meet in MeetCal to see the sessions you saved for it."
        } else {
            dialog = "You don't have any upcoming saved sessions for \(selectedMeet). To check another meet, select it in MeetCal."
        }

        return .result(
            value: saved,
            dialog: dialog,
            view: SnippetListView(
                title: selectedMeet.isEmpty ? "Saved Sessions" : selectedMeet,
                subtitle: isPartial ? "Saved Sessions • Next \(shownCount) of \(saved.count)" : "Saved Sessions",
                rows: rows,
                emptyMessage: "No saved sessions",
                systemImage: "bookmark.fill"
            )
        )
    }
}

struct GetAthleteResultsIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Athlete Results"
    static var description = IntentDescription("Get an athlete's best lifts and recent competition results.")

    @Parameter(title: "Athlete Name", requestValueDialog: "Whose results do you want?")
    var name: String

    private static let recentResultCount = 5

    private static var bestsWindow: String {
        let years = HistoryCutoff.yearBestsYears
        return years == 1 ? "the past year" : "the past \(years) years"
    }

    private static var bestsTitle: String {
        let years = HistoryCutoff.yearBestsYears
        return years == 1 ? "Bests (Past Year)" : "Bests (Past \(years) Years)"
    }

    private static let otherResultsChoice = "Other Results For This Name"

    private static func choiceTitles(_ lifters: [APILifterChoice]) -> [String] {
        var seen: [String: Int] = [:]
        return lifters.map { choice in
            let count = choice.results == 1 ? "1 result" : "\(Int(choice.results)) results"
            let latest = choice.latest_date.isEmpty ? "" : "latest \(APIDateFormat.pretty(choice.latest_date))"
            let title = [choice.name, choice.label, count, latest].filter { !$0.isEmpty }.joined(separator: " · ")
            let repeats = seen[title, default: 0]
            seen[title] = repeats + 1
            return repeats == 0 ? title : "\(title) (\(repeats + 1))"
        }
    }

    private func pickedLifter(from answer: APIAthleteAnswer) async throws -> (lifter: String?, other: Bool)? {
        guard answer.isChoice, let lifters = answer.lifters, !lifters.isEmpty else { return nil }
        let titles = Self.choiceTitles(lifters)
        var options = titles
        if (answer.other_results ?? 0) > 0 { options.append(Self.otherResultsChoice) }
        let picked = try await $name.requestDisambiguation(among: options, dialog: "Which \(name) do you mean?")
        if picked == Self.otherResultsChoice { return (nil, true) }
        guard let index = titles.firstIndex(of: picked) else { return nil }
        return (lifters[index].id, false)
    }

    func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
        guard PremiumGate.isUnlocked else {
            let (dialog, view) = await PremiumGate.refusedAnswer(.athleteResults)
            return .result(dialog: dialog, view: view)
        }
        guard let name = CompDataFilters.clean(name) else { throw $name.needsValueError("Whose results do you want?") }

        var answer: APIAthleteAnswer
        do {
            answer = try await MeetCalAPI.shared.athlete(name: name, lifter: nil, other: false)
        } catch {
            let (dialog, view) = PremiumGate.failedAnswer(error, for: .athleteResults, title: name)
            return .result(dialog: dialog, view: view)
        }
        let pick = try await pickedLifter(from: answer)
        let results: [APILiftingResult]
        do {
            if let pick {
                answer = try await MeetCalAPI.shared.athlete(name: name, lifter: pick.lifter, other: pick.other)
            }
            results = try answer.rows()
        } catch {
            let (dialog, view) = PremiumGate.failedAnswer(error, for: .athleteResults, title: name)
            return .result(dialog: dialog, view: view)
        }
        let shownName = answer.lifter?.name ?? name
        let best = answer.year_bests.flatMap { $0.hasAnyBest ? $0 : nil }

        var rows: [SnippetRow] = []

        if let best {
            let snatch = positiveKg(best.best_snatch)
            let cj = positiveKg(best.best_cj)
            let total = positiveKg(best.best_total)
            rows.append(SnippetRow(
                leading: "",
                title: Self.bestsTitle,
                subtitle: "Sn \(snatch.map(String.init) ?? "—") • CJ \(cj.map(String.init) ?? "—")",
                trailing: total.map { "\($0) kg" } ?? "—"
            ))
        }

        for result in results.prefix(Self.recentResultCount) {
            let total = positiveKg(result.total.map(Double.init)).map { "\($0) kg" } ?? "—"
            let bodyWeight = result.body_weight.flatMap { $0 > 0 ? "\(kgString($0)) BW" : nil }
            rows.append(SnippetRow(
                leading: "",
                title: result.meet ?? "Meet",
                subtitle: [result.date.map { APIDateFormat.pretty($0) }, bodyWeight].compactMap { $0 }.joined(separator: " • "),
                trailing: total
            ))
        }

        let dialog: IntentDialog
        if rows.isEmpty {
            dialog = "I couldn't find results for \(shownName)."
        } else if let total = positiveKg(best?.best_total) {
            dialog = "\(shownName)'s best total over \(Self.bestsWindow) is \(total) kilograms."
        } else {
            dialog = "Here are recent results for \(shownName)."
        }

        return .result(
            dialog: dialog,
            view: SnippetListView(
                title: shownName,
                subtitle: "Results",
                rows: rows,
                emptyMessage: "No results found",
                systemImage: "trophy.fill"
            )
        )
    }
}

private func positiveKg(_ value: Double?) -> Int? {
    guard let value, value > 0 else { return nil }
    return Int(value)
}

private func kgString(_ value: Double?) -> String {
    guard let value, value.isFinite, value > 0 else { return "—" }
    if value.rounded() == value {
        return "\(Int(value))kg"
    }
    return "\(value)kg"
}

struct CompDataAnswer {
    let dialog: IntentDialog
    let view: SnippetListView
    let rows: [CompDataRowEntity]

    init(dialog: IntentDialog, view: SnippetListView, rows: [CompDataRowEntity] = []) {
        self.dialog = dialog
        self.view = view
        self.rows = rows
    }

    init(_ set: CompDataDestination, text: String, title: String, subtitle: String, emptyMessage: String, rows: [SnippetRow]) {
        self.init(
            dialog: "\(text)",
            view: SnippetListView(
                title: title,
                subtitle: subtitle,
                rows: rows,
                emptyMessage: emptyMessage,
                systemImage: set.systemImage,
                rowLimit: set.rowLimit
            ),
            rows: rows.enumerated().map { index, row in
                CompDataRowEntity(
                    id: "\(title)-\(index)-\(row.leading)-\(row.title)-\(row.trailing ?? "")",
                    category: title,
                    leading: row.leading,
                    title: row.title,
                    subtitle: row.subtitle,
                    trailing: row.trailing
                )
            }
        )
    }
}

private func gatedCompDataAnswer(
    _ set: CompDataDestination,
    filters: CompDataFilters,
    live: (CompDataFilters) async throws -> CompDataAnswer
) async -> CompDataAnswer {
    guard PremiumGate.isUnlocked else {
        let (dialog, view) = await PremiumGate.refusedAnswer(.compData(set))
        return CompDataAnswer(dialog: dialog, view: view)
    }
    let saved = filters.isEmpty ? savedCompDataAnswer(set) : nil
    if let saved, MeetCalAPI.canReadSavedData() { return saved }
    do {
        return try await live(filters)
    } catch {
        if let saved, MeetCalAPI.canReadSavedData(offline: true) { return saved }
        let (dialog, view) = PremiumGate.failedAnswer(error, for: .compData(set))
        return CompDataAnswer(dialog: dialog, view: view)
    }
}

private extension CompDataDestination {
    var rowLimit: Int { self == .rankings ? SnippetListView.defaultRowLimit : .max }

    var savedPayload: SharedDataPayload? {
        switch self {
        case .qualifyingTotals: return SharedStore.qualifyingTotalsPayload()
        case .standards: return SharedStore.standardsPayload()
        case .rankings: return SharedStore.intlRankingsPayload()
        case .records: return nil
        }
    }
}

private func savedCompDataAnswer(_ set: CompDataDestination) -> CompDataAnswer? {
    guard let payload = set.savedPayload, !payload.rows.isEmpty else { return nil }
    return CompDataAnswer(
        set,
        text: "Here are your \(payload.title).",
        title: payload.title,
        subtitle: payload.subtitle,
        emptyMessage: payload.emptyMessage,
        rows: payload.rows.map {
            SnippetRow(leading: $0.leading, title: $0.title, subtitle: $0.subtitle, trailing: $0.trailing)
        }
    )
}

func weightClassKey(_ value: String) -> String {
    var compact = value.lowercased().filter { !$0.isWhitespace }
    if compact.hasSuffix("kg") { compact.removeLast(2) }
    let number = compact.filter { $0.isASCII && ($0.isNumber || $0 == ".") }
    guard !number.isEmpty else { return compact }
    let isPlus = compact.contains("+") || compact.contains(">") || compact.hasSuffix("plus")
    return isPlus ? "+\(number)" : number
}

private func liveCompDataAnswer<Row>(
    _ set: CompDataDestination,
    filters: CompDataFilters,
    tableAgeCategories: [String?],
    list: CompDataList<Row>,
    row: (Row) -> SnippetRow
) -> CompDataAnswer {
    let rows = list.rows.prefix(set.rowLimit).map(row)
    return CompDataAnswer(
        set,
        text: rows.isEmpty
            ? missText(
                noun: set.noun,
                filterLabels: list.labels,
                askedAgeCategory: filters.ageCategory,
                tableAgeCategories: tableAgeCategories
            )
            : "Here are \(set.noun) from MeetCal.",
        title: set.title,
        subtitle: filterSubtitle(list.labels),
        emptyMessage: "No \(set.noun) found",
        rows: rows
    )
}

private func missText(
    noun: String,
    filterLabels: [String?],
    askedAgeCategory: String?,
    tableAgeCategories: [String?]
) -> String {
    let described = filterLabels.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
    var text = described.isEmpty
        ? "I couldn't find \(noun)."
        : "I couldn't find \(noun) for \(described)."
    let available = Array(Set(tableAgeCategories.compactMap { $0 }.filter { !$0.isEmpty })).sorted()
    if let askedAgeCategory,
       !available.isEmpty,
       !available.contains(where: { $0.caseInsensitiveCompare(askedAgeCategory) == .orderedSame }) {
        let list = available.count == 1
            ? available[0]
            : available.dropLast().joined(separator: ", ") + " and " + (available.last ?? "")
        text += " \(noun.prefix(1).uppercased() + noun.dropFirst()) exist for \(list)."
    }
    return text
}

private func filterSubtitle(_ parts: [String?]) -> String {
    let joined = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " • ")
    return joined.isEmpty ? "Latest data" : joined
}

private func liveQualifyingTotalsResult(filters: CompDataFilters) async throws -> CompDataAnswer {
    let apiRows = try await MeetCalAPI.shared.qualifyingTotals()
    let list = CompDataDefaults.totals(in: apiRows, given: filters)
    return liveCompDataAnswer(.qualifyingTotals, filters: filters, tableAgeCategories: apiRows.map(\.age_category), list: list) {
        SnippetRow(
            leading: $0.weight_class ?? "",
            title: $0.event_name ?? "Qualifying Total",
            subtitle: [$0.gender, $0.age_category].compactMap { $0 }.joined(separator: " • "),
            trailing: kgString($0.qualifying_total)
        )
    }
}

private func liveStandardsResult(filters: CompDataFilters) async throws -> CompDataAnswer {
    let apiRows = try await MeetCalAPI.shared.standards()
    let list = CompDataDefaults.standards(in: apiRows, given: filters)
    return liveCompDataAnswer(.standards, filters: filters, tableAgeCategories: apiRows.map(\.age_category), list: list) {
        SnippetRow(
            leading: $0.weight_class ?? "",
            title: kgString($0.standard_a),
            subtitle: [$0.gender, $0.age_category].compactMap { $0 }.joined(separator: " • "),
            trailing: kgString($0.standard_b)
        )
    }
}

private func liveRankingsResult(filters: CompDataFilters) async throws -> CompDataAnswer {
    let apiRows = try await MeetCalAPI.shared.intlRankings()
    let list = CompDataDefaults.rankings(in: apiRows, given: filters)
        .sorted { ($0.ranking ?? Int.max) < ($1.ranking ?? Int.max) }
    return liveCompDataAnswer(.rankings, filters: filters, tableAgeCategories: apiRows.map(\.age_category), list: list) {
        SnippetRow(
            leading: $0.ranking.map { "#\($0)" } ?? "",
            title: $0.name ?? "Athlete",
            subtitle: [$0.weight_class, $0.total.map { kgString($0) }].compactMap { $0 }.joined(separator: " • "),
            trailing: $0.percent_a.map { "\($0)%" }
        )
    }
}

private func liveRecordsResult(filters: CompDataFilters) async throws -> CompDataAnswer {
    let apiRows = try await MeetCalAPI.shared.records()
    let list = CompDataDefaults.records(in: apiRows, given: filters)
    return liveCompDataAnswer(.records, filters: filters, tableAgeCategories: apiRows.map(\.age_category), list: list) {
        SnippetRow(
            leading: $0.weight_class ?? "",
            title: "Sn \(kgString($0.snatch_record))",
            subtitle: [$0.record_type, $0.gender, $0.age_category].compactMap { $0 }.joined(separator: " • "),
            trailing: "Total \(kgString($0.total_record))"
        )
    }
}

struct GetQualifyingTotalsIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Qualifying Totals"
    static var description = IntentDescription("Show qualifying totals, optionally filtered by gender, age category, weight class, or event.")

    @Parameter(title: "Gender")
    var gender: IntentGender?

    @Parameter(title: "Age Category")
    var ageCategory: IntentAgeCategory?

    @Parameter(title: "Weight Class")
    var weightClass: String?

    @Parameter(title: "Event")
    var event: String?

    func perform() async throws -> some IntentResult & ReturnsValue<[CompDataRowEntity]> & ProvidesDialog & ShowsSnippetView {
        let filters = CompDataFilters(
            gender: gender?.apiValue,
            ageCategory: ageCategory?.apiValue,
            weightClass: CompDataFilters.clean(weightClass),
            event: CompDataFilters.clean(event)
        )
        let answer = await gatedCompDataAnswer(.qualifyingTotals, filters: filters, live: liveQualifyingTotalsResult)
        return .result(value: answer.rows, dialog: answer.dialog, view: answer.view)
    }
}

struct GetStandardsIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Standards"
    static var description = IntentDescription("Show A/B standards, optionally filtered by gender, age category, or weight class.")

    @Parameter(title: "Gender")
    var gender: IntentGender?

    @Parameter(title: "Age Category")
    var ageCategory: IntentAgeCategory?

    @Parameter(title: "Weight Class")
    var weightClass: String?

    func perform() async throws -> some IntentResult & ReturnsValue<[CompDataRowEntity]> & ProvidesDialog & ShowsSnippetView {
        let filters = CompDataFilters(
            gender: gender?.apiValue,
            ageCategory: ageCategory?.apiValue,
            weightClass: CompDataFilters.clean(weightClass)
        )
        let answer = await gatedCompDataAnswer(.standards, filters: filters, live: liveStandardsResult)
        return .result(value: answer.rows, dialog: answer.dialog, view: answer.view)
    }
}

struct GetRankingsIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Rankings"
    static var description = IntentDescription("Show international rankings, optionally filtered by meet, gender, age category, or weight class.")

    @Parameter(title: "Meet")
    var meet: String?

    @Parameter(title: "Gender")
    var gender: IntentGender?

    @Parameter(title: "Age Category")
    var ageCategory: IntentAgeCategory?

    @Parameter(title: "Weight Class")
    var weightClass: String?

    func perform() async throws -> some IntentResult & ReturnsValue<[CompDataRowEntity]> & ProvidesDialog & ShowsSnippetView {
        let filters = CompDataFilters(
            gender: gender?.apiValue,
            ageCategory: ageCategory?.apiValue,
            weightClass: CompDataFilters.clean(weightClass),
            meet: CompDataFilters.clean(meet)
        )
        let answer = await gatedCompDataAnswer(.rankings, filters: filters, live: liveRankingsResult)
        return .result(value: answer.rows, dialog: answer.dialog, view: answer.view)
    }
}

struct GetRecordsIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Records"
    static var description = IntentDescription("Show competition records, optionally filtered by record type, gender, age category, or weight class.")

    @Parameter(title: "Record Type")
    var recordType: String?

    @Parameter(title: "Gender")
    var gender: IntentGender?

    @Parameter(title: "Age Category")
    var ageCategory: IntentAgeCategory?

    @Parameter(title: "Weight Class")
    var weightClass: String?

    func perform() async throws -> some IntentResult & ReturnsValue<[CompDataRowEntity]> & ProvidesDialog & ShowsSnippetView {
        let filters = CompDataFilters(
            gender: gender?.apiValue,
            ageCategory: ageCategory?.apiValue,
            weightClass: CompDataFilters.clean(weightClass),
            recordType: CompDataFilters.clean(recordType)
        )
        let answer = await gatedCompDataAnswer(.records, filters: filters, live: liveRecordsResult)
        return .result(value: answer.rows, dialog: answer.dialog, view: answer.view)
    }
}

struct OpenSessionDetailsIntent: AppIntent {
    static var title: LocalizedStringResource = "Open Session Details"
    static var description = IntentDescription("Open a saved session's details in MeetCal.")
    static var openAppWhenRun = true

    @Parameter(title: "Session", requestValueDialog: "Which session?")
    var session: SavedSessionEntity

    func perform() async throws -> some IntentResult {
        try await AppLink.open(session.deepLinkURL ?? MeetCalDeepLinks.saved)
        return .result()
    }
}

struct OpenSavedSessionsIntent: AppIntent {
    static var title: LocalizedStringResource = "Open Saved Sessions"
    static var description = IntentDescription("Open saved sessions in MeetCal.")
    static var openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        try await AppLink.open(MeetCalDeepLinks.saved)
        return .result()
    }
}

struct OpenCompDataIntent: AppIntent {
    static var title: LocalizedStringResource = "Open Competition Data"
    static var description = IntentDescription("Open a competition data screen in MeetCal.")
    static var openAppWhenRun = true

    @Parameter(title: "Data")
    var destination: CompDataDestination

    func perform() async throws -> some IntentResult {
        try await AppLink.open(destination.url)
        return .result()
    }
}
