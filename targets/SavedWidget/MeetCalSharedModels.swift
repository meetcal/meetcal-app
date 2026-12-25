import Foundation

enum MeetCalShared {
    static let appGroupIdentifier = "group.com.memohnsen.meetcal"

    static var defaults: UserDefaults {
        UserDefaults(suiteName: appGroupIdentifier) ?? .standard
    }

    enum Key {
        static let selectedMeet = "selectedMeet"
        static let savedSessions = "savedSessions"
        static let qualifyingTotals = "qualifyingTotalsWidgetData"
        static let standards = "standardsWidgetData"
        static let intlRankings = "intlRankingsWidgetData"
        static let entitlementHint = "premiumEntitlementHint"
    }

    static func hasPremiumEntitlementHint(in defaults: UserDefaults = MeetCalShared.defaults) -> Bool {
        defaults.bool(forKey: Key.entitlementHint)
    }

    static func selectedMeet(in defaults: UserDefaults = MeetCalShared.defaults) -> String {
        defaults.string(forKey: Key.selectedMeet) ?? ""
    }

    static func allSavedSessions(in defaults: UserDefaults = MeetCalShared.defaults) -> [MeetCalSharedSavedSession] {
        guard let data = defaults.data(forKey: Key.savedSessions),
              let rows = try? JSONDecoder().decode([MeetCalSharedSavedSessionRow].self, from: data) else {
            return []
        }
        return rows.map { MeetCalSharedSavedSession(row: $0) }
    }

    static func upcomingSavedSessions(
        in defaults: UserDefaults = MeetCalShared.defaults,
        at now: Date = Date()
    ) -> [MeetCalSharedSavedSession] {
        allSavedSessions(in: defaults).filter { !$0.hasStarted(at: now) }
    }

    static func dataPayload(forKey key: String, in defaults: UserDefaults = MeetCalShared.defaults) -> MeetCalSharedDataPayload? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(MeetCalSharedDataPayload.self, from: data)
    }
}

enum MeetCalDeepLinks {
    static let scheme = "meetcal"

    static let saved = URL(string: "meetcal:///open/saved")!
    static let qualifyingTotals = URL(string: "meetcal:///comp-data/new-qualifying-totals")!
    static let standards = URL(string: "meetcal:///comp-data/new-standards")!
    static let rankings = URL(string: "meetcal:///comp-data/rankings")!
    static let records = URL(string: "meetcal:///comp-data/records")!

    static func sessionDetails(
        id: String?,
        meet: String?,
        sessionNumber: Int,
        platform: String,
        weightClass: String?,
        startTime: String?,
        weighInTime: String?,
        date: String?
    ) -> URL? {
        var components = URLComponents()
        components.scheme = scheme
        components.host = ""
        components.path = "/shared-screens/schedule-details"
        components.queryItems = [
            URLQueryItem(name: "id", value: id),
            URLQueryItem(name: "meet", value: meet),
            URLQueryItem(name: "sessionNumber", value: String(sessionNumber)),
            URLQueryItem(name: "platform", value: platform),
            URLQueryItem(name: "weightClass", value: weightClass),
            URLQueryItem(name: "startTime", value: startTime),
            URLQueryItem(name: "weighInTime", value: weighInTime),
            URLQueryItem(name: "date", value: date),
        ].filter { item in
            guard let value = item.value else { return false }
            return !value.isEmpty
        }
        return components.url
    }
}

struct MeetCalSharedSavedSessionRow: Codable, Equatable {
    let id: String?
    let meet: String?
    let platform: String
    let platformColor: String?
    let session_number: Int
    let start_time: String
    let start_at_ms: Double?
    let weigh_in_time: String?
    let weight_class: String
    let date: String
    let day_label: String?
    let time_zone: String?
    let url: String?
}

struct MeetCalSharedSavedSession: Codable {
    let id: String?
    let meet: String?
    let platform: String
    let platformColor: String?
    let sessionNumber: Int
    let startTime: String
    let startAt: Date?
    let weighInTime: String?
    let weightClass: String
    let date: String
    let dayLabel: String?
    let url: String?

    init(
        id: String? = nil,
        meet: String? = nil,
        platform: String,
        platformColor: String? = nil,
        sessionNumber: Int,
        startTime: String,
        startAt: Date? = nil,
        weighInTime: String? = nil,
        weightClass: String,
        date: String,
        dayLabel: String? = nil,
        url: String? = nil
    ) {
        self.id = id
        self.meet = meet
        self.platform = platform
        self.platformColor = platformColor
        self.sessionNumber = sessionNumber
        self.startTime = startTime
        self.startAt = startAt
        self.weighInTime = weighInTime
        self.weightClass = weightClass
        self.date = date
        self.dayLabel = dayLabel
        self.url = url
    }

    init(row: MeetCalSharedSavedSessionRow) {
        self.init(
            id: row.id,
            meet: row.meet,
            platform: row.platform,
            platformColor: row.platformColor,
            sessionNumber: row.session_number,
            startTime: row.start_time,
            startAt: row.start_at_ms.map { Date(timeIntervalSince1970: $0 / 1000) },
            weighInTime: row.weigh_in_time,
            weightClass: row.weight_class,
            date: row.date,
            dayLabel: row.day_label,
            url: row.url
        )
    }

    var stableID: String {
        id ?? "\(meet ?? "")|\(sessionNumber)|\(platform)|\(date)"
    }

    var formattedStartTime: String {
        startTime
    }

    var detailLine: String {
        [dayLabel ?? "", weightClass]
            .filter { !$0.isEmpty }
            .joined(separator: " • ")
    }

    func hasStarted(at now: Date) -> Bool {
        guard let startAt else { return false }
        return startAt <= now
    }

    var isPast: Bool {
        hasStarted(at: Date())
    }
}

struct MeetCalSharedDataRow: Codable, Hashable {
    let leading: String
    let title: String
    let trailing: String
    let subtitle: String?
}

struct MeetCalSharedDataPayload: Codable {
    let title: String
    let subtitle: String
    let emptyMessage: String
    let linkURL: String?
    let maxRows: Int?
    let rows: [MeetCalSharedDataRow]
}

typealias SessionsRowForWidget = MeetCalSharedSavedSessionRow
typealias WidgetSession = MeetCalSharedSavedSession
typealias DataWidgetRow = MeetCalSharedDataRow
typealias DataWidgetPayload = MeetCalSharedDataPayload

typealias SharedSavedSessionRow = MeetCalSharedSavedSessionRow
typealias SharedSavedSession = MeetCalSharedSavedSession
typealias SharedDataRow = MeetCalSharedDataRow
typealias SharedDataPayload = MeetCalSharedDataPayload
