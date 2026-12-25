import Foundation
import AppIntents

enum CompDataDestination: String, AppEnum {
    case qualifyingTotals
    case standards
    case rankings
    case records

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Competition Data")

    static var caseDisplayRepresentations: [CompDataDestination: DisplayRepresentation] = [
        .qualifyingTotals: "Qualifying Totals",
        .standards: "A/B Standards",
        .rankings: "International Rankings",
        .records: "Records",
    ]

    var title: String {
        Self.caseDisplayRepresentations[self].map { String(localized: $0.title) } ?? rawValue
    }

    var noun: String {
        switch self {
        case .qualifyingTotals: return "qualifying totals"
        case .standards: return "A and B standards"
        case .rankings: return "international rankings"
        case .records: return "records"
        }
    }

    var systemImage: String {
        switch self {
        case .qualifyingTotals: return "target"
        case .standards: return "chart.bar"
        case .rankings: return "globe.americas.fill"
        case .records: return "medal.fill"
        }
    }

    var url: URL {
        switch self {
        case .qualifyingTotals: return MeetCalDeepLinks.qualifyingTotals
        case .standards: return MeetCalDeepLinks.standards
        case .rankings: return MeetCalDeepLinks.rankings
        case .records: return MeetCalDeepLinks.records
        }
    }
}

enum IntentGender: String, AppEnum {
    case men
    case women

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Gender")

    static var caseDisplayRepresentations: [IntentGender: DisplayRepresentation] = [
        .men: "Men",
        .women: "Women",
    ]

    var apiValue: String {
        switch self {
        case .men: return "Men"
        case .women: return "Women"
        }
    }
}

enum IntentAgeCategory: String, AppEnum {
    case youth
    case junior
    case senior
    case masters
    case university
    case u15
    case u17
    case u20
    case u23

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Age Category")

    static var caseDisplayRepresentations: [IntentAgeCategory: DisplayRepresentation] = [
        .youth: "Youth",
        .junior: "Junior",
        .senior: "Senior",
        .masters: "Masters",
        .university: "University",
        .u15: "U15",
        .u17: "U17",
        .u20: "U20",
        .u23: "U23",
    ]

    var apiValue: String {
        switch self {
        case .youth: return "Youth"
        case .junior: return "Junior"
        case .senior: return "Senior"
        case .masters: return "Masters"
        case .university: return "University"
        case .u15: return "U15"
        case .u17: return "U17"
        case .u20: return "U20"
        case .u23: return "U23"
        }
    }
}

struct CompDataFilters {
    var gender: String? = nil
    var ageCategory: String? = nil
    var weightClass: String? = nil
    var event: String? = nil
    var recordType: String? = nil
    var meet: String? = nil

    var isEmpty: Bool {
        gender == nil && ageCategory == nil && weightClass == nil
            && event == nil && recordType == nil && meet == nil
    }

    var list: String? { event ?? recordType ?? meet }

    static func clean(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}

struct CompDataKey {
    let list: String?
    let ageCategory: String?
    let gender: String?
    let weightClass: String?
}

struct CompDataList<Row> {
    let name: String?
    let ageCategory: String?
    let gender: String?
    let weightClass: String?
    var rows: [Row]

    var labels: [String?] { [name, gender, ageCategory, weightClass] }

    func sorted(by areInOrder: (Row, Row) -> Bool) -> CompDataList {
        var list = self
        list.rows.sort(by: areInOrder)
        return list
    }
}

enum CompDataDefaults {
    static let gender = "Men"
    static let ageCategory = "Senior"
    static let seasonPattern = #"^\d{4} "#
    static let eventPatterns = [#"^\d{4} Nationals$"#, #"^Nationals$"#]
    static let ageCategoryOrder = [
        "u11",
        "u13",
        "u15",
        "u17",
        "youth",
        "collegiate",
        "junior",
        "university",
        "u23",
        "u25",
        "senior",
    ]
    static let recordType = "USAW"

    static func totals(in rows: [APIQualifyingTotalRow], given: CompDataFilters) -> CompDataList<APIQualifyingTotalRow> {
        list(in: rows, given: given, preferred: event(in:)) {
            CompDataKey(list: $0.event_name, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func rankings(in rows: [APIIntlRankingRow], given: CompDataFilters) -> CompDataList<APIIntlRankingRow> {
        list(in: rows, given: given, preferred: { $0.first }) {
            CompDataKey(list: $0.meet, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func standards(in rows: [APIStandardRow], given: CompDataFilters) -> CompDataList<APIStandardRow> {
        list(in: rows, given: given, preferred: { $0.first }) {
            CompDataKey(list: nil, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func records(in rows: [APIRecordRow], given: CompDataFilters) -> CompDataList<APIRecordRow> {
        list(in: rows, given: given, preferred: recordType(in:)) {
            CompDataKey(list: $0.record_type, ageCategory: $0.age_category, gender: $0.gender, weightClass: $0.weight_class)
        }
    }

    static func list<Row>(
        in rows: [Row],
        given: CompDataFilters,
        preferred: ([String]) -> String?,
        key: (Row) -> CompDataKey
    ) -> CompDataList<Row> {
        let askedLists = given.list.map { SpokenName.matches($0, in: distinct(rows.map { key($0).list })) }
        let matching = rows.filter { row in
            let key = key(row)
            return askedLists.map { $0.contains(key.list ?? "") } ?? true
                && isSame(key.ageCategory, given.ageCategory)
                && isSame(key.gender, given.gender)
                && isSame(key.weightClass.map(weightClassKey), given.weightClass.map(weightClassKey))
        }
        guard !matching.isEmpty else {
            return CompDataList(
                name: given.list,
                ageCategory: given.ageCategory,
                gender: given.gender,
                weightClass: given.weightClass,
                rows: []
            )
        }
        let name = preferred(distinct(matching.map { key($0).list }))
        let listRows = matching.filter { key($0).list == name }
        let ageCategory = ageCategory(in: distinct(listRows.map { key($0).ageCategory }))
        let ageRows = listRows.filter { key($0).ageCategory == ageCategory }
        let gender = gender(in: distinct(ageRows.map { key($0).gender }))
        return CompDataList(
            name: name,
            ageCategory: ageCategory,
            gender: gender,
            weightClass: given.weightClass,
            rows: ageRows.filter { key($0).gender == gender }
        )
    }

    private static func isSame(_ value: String?, _ asked: String?) -> Bool {
        guard let asked else { return true }
        return value?.caseInsensitiveCompare(asked) == .orderedSame
    }

    private static func distinct(_ values: [String?]) -> [String] {
        var seen = Set<String>()
        return values.compactMap { $0 }.filter { seen.insert($0).inserted }
    }

    static func recordType(in types: [String]) -> String? {
        types.contains(recordType) ? recordType : types.min(by: precedes)
    }

    static func event(in events: [String]) -> String? {
        let sorted = newestFirst(events)
        for pattern in eventPatterns {
            if let preferred = sorted.first(where: { $0.range(of: pattern, options: .regularExpression) != nil }) {
                return preferred
            }
        }
        return sorted.first
    }

    static func newestFirst(_ events: [String]) -> [String] {
        events.sorted { lhs, rhs in
            let seasons = (season(of: lhs), season(of: rhs))
            return seasons.0 == seasons.1 ? precedes(lhs, rhs) : seasons.0 > seasons.1
        }
    }

    static func season(of event: String) -> Int {
        guard let prefix = event.range(of: seasonPattern, options: .regularExpression) else { return 0 }
        return Int(event[prefix].dropLast()) ?? 0
    }

    static func ageCategory(in categories: [String]) -> String? {
        categories.contains(ageCategory) ? ageCategory : categories.min(by: isYounger)
    }

    private static func isYounger(_ lhs: String, _ rhs: String) -> Bool {
        let ranks = (ageRank(lhs), ageRank(rhs))
        if ranks.0 != ranks.1 { return ranks.0 < ranks.1 }
        guard ranks.0 > ageCategoryOrder.count, let lhsAge = firstNumber(in: lhs), let rhsAge = firstNumber(in: rhs)
        else { return precedes(lhs, rhs) }
        return lhsAge < rhsAge
    }

    private static func ageRank(_ category: String) -> Int {
        let name = category.lowercased()
        return ageCategoryOrder.firstIndex(of: name) ?? ageCategoryOrder.count + (name.hasPrefix("masters") ? 1 : 0)
    }

    private static func firstNumber(in text: String) -> Int? {
        text.range(of: "[0-9]+", options: .regularExpression).flatMap { Int(text[$0]) }
    }

    static func gender(in genders: [String]) -> String? {
        genders.contains(gender) ? gender : genders.min(by: precedes)
    }

    private static func precedes(_ lhs: String, _ rhs: String) -> Bool {
        lhs.compare(rhs, options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US"))
            == .orderedAscending
    }
}

enum SpokenName {
    static func matches(_ spoken: String, in names: [String]) -> [String] {
        let asked = words(spoken)
        guard !asked.isEmpty else { return [] }
        let exact = names.filter { words($0) == asked }
        guard exact.isEmpty else { return exact }
        return names.filter { name in
            let known = words(name)
            return asked.allSatisfy { word in known.contains { $0.hasPrefix(word) } }
        }
    }

    private static func words(_ name: String) -> [String] {
        name.lowercased()
            .filter { $0 != "'" && $0 != "’" }
            .split { !$0.isLetter && !$0.isNumber }
            .map(String.init)
    }
}

struct MeetEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Meet")
    static var defaultQuery = MeetQuery()

    var id: String
    var name: String
    var dates: String
    var location: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "\(name)",
            subtitle: "\(dates)\(location.isEmpty ? "" : " • \(location)")"
        )
    }

    init(id: String, name: String, dates: String, location: String) {
        self.id = id
        self.name = name
        self.dates = dates
        self.location = location
    }

    init(api meet: APIMeet) {
        self.id = meet.id ?? meet.name
        self.name = meet.name
        self.dates = meet.datesLine
        self.location = meet.locationLine
    }
}

struct AthleteEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Athlete")
    static var defaultQuery = AthleteQuery()

    static let idSeparator = "||"

    var id: String
    var name: String
    var club: String?
    var weightClass: String?
    var sessionNumber: Int?
    var platform: String?
    var meet: String?

    var displayRepresentation: DisplayRepresentation {
        var parts: [String] = []
        if let weightClass, !weightClass.isEmpty { parts.append(weightClass) }
        if let club, !club.isEmpty { parts.append(club) }
        if let sessionNumber, let platform {
            parts.append("Session \(sessionNumber) • \(platform)")
        }
        return DisplayRepresentation(
            title: "\(name)",
            subtitle: parts.isEmpty ? nil : "\(parts.joined(separator: " • "))"
        )
    }

    static func makeID(memberID: String?, name: String) -> String {
        (memberID ?? "") + idSeparator + name
    }

    static func name(fromID id: String) -> String? {
        guard let separator = id.range(of: idSeparator) else { return nil }
        let name = id[separator.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? nil : name
    }

    init(id: String, name: String, club: String?, weightClass: String?, sessionNumber: Int?, platform: String?, meet: String?) {
        self.id = id
        self.name = name
        self.club = club
        self.weightClass = weightClass
        self.sessionNumber = sessionNumber
        self.platform = platform
        self.meet = meet
    }

    init(named name: String) {
        self.init(id: Self.makeID(memberID: nil, name: name), name: name, club: nil, weightClass: nil, sessionNumber: nil, platform: nil, meet: nil)
    }

    init?(nameOnlyID id: String) {
        guard let name = Self.name(fromID: id) else { return nil }
        self.init(id: id, name: name, club: nil, weightClass: nil, sessionNumber: nil, platform: nil, meet: nil)
    }

    init(api athlete: APIAthlete) {
        self.id = Self.makeID(memberID: athlete.member_id, name: athlete.name)
        self.name = athlete.name
        self.club = athlete.club
        self.weightClass = athlete.weight_class
        self.sessionNumber = athlete.session_number
        self.platform = athlete.session_platform
        self.meet = athlete.meet
    }
}

enum SessionLine {
    static func text(platform: String, day: String?, startTime: String?, weightClass: String?) -> String {
        let knownStart = startTime.flatMap { APITimeFormat.parse($0) == nil ? nil : APITimeFormat.display($0) }
        let when = [day, knownStart].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return [platform, when, weightClass ?? ""].filter { !$0.isEmpty }.joined(separator: " • ")
    }
}

struct SessionEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Session")
    static var defaultQuery = SessionQuery()

    var id: String

    @Property(title: "Meet")
    var meet: String

    @Property(title: "Session Number")
    var sessionNumber: Int

    @Property(title: "Platform")
    var platform: String

    @Property(title: "Weight Class")
    var weightClass: String?

    @Property(title: "Start")
    var startsAt: Date?

    var startTime: String?
    var weighInTime: String?
    var date: String?
    var timeZone: String?

    init(
        id: String,
        meet: String,
        sessionNumber: Int,
        platform: String,
        weightClass: String?,
        startTime: String?,
        weighInTime: String?,
        date: String?,
        timeZone: String?,
        startsAt: Date?
    ) {
        self.id = id
        self.meet = meet
        self.sessionNumber = sessionNumber
        self.platform = platform
        self.weightClass = weightClass
        self.startTime = startTime
        self.weighInTime = weighInTime
        self.date = date
        self.timeZone = timeZone
        self.startsAt = startsAt
    }

    init?(upcoming entry: APIUpcomingEntry) {
        guard let sessionNumber = entry.session_number, let platform = entry.session_platform else { return nil }
        self.init(
            id: SessionQuery.makeID(meet: entry.meet, sessionNumber: sessionNumber, platform: platform),
            meet: entry.meet,
            sessionNumber: sessionNumber,
            platform: platform,
            weightClass: entry.weight_class.isEmpty ? nil : entry.weight_class,
            startTime: entry.start_time.map(APITimeFormat.display),
            weighInTime: entry.weigh_in_time.map(APITimeFormat.display),
            date: entry.date,
            timeZone: entry.time_zone,
            startsAt: MeetLocalTime.instant(date: entry.date, time: entry.start_time, timeZone: entry.time_zone)
        )
    }

    var spokenStart: String? {
        guard let startsAt, let timeZone else { return startTime }
        return MeetLocalTime.spoken(startsAt, timeZone: timeZone)
    }

    var deepLinkURL: URL? {
        MeetCalDeepLinks.sessionDetails(
            id: id,
            meet: meet,
            sessionNumber: sessionNumber,
            platform: platform,
            weightClass: weightClass,
            startTime: startTime,
            weighInTime: weighInTime,
            date: date
        )
    }

    var scheduleLine: String {
        SessionLine.text(platform: platform, day: APIDayFormat.short(date), startTime: startTime, weightClass: weightClass)
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "Session \(sessionNumber)",
            subtitle: "\(scheduleLine)"
        )
    }
}

struct SavedSessionEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Saved Session")
    static var defaultQuery = SavedSessionQuery()

    var id: String
    var meet: String
    var sessionNumber: Int
    var platform: String
    var weightClass: String
    var startTime: String
    var weighInTime: String?
    var date: String
    var dayLabel: String?
    var detailLine: String
    var url: String?

    var deepLinkURL: URL? {
        if let url, let parsed = URL(string: url) { return parsed }
        return MeetCalDeepLinks.sessionDetails(
            id: id,
            meet: meet,
            sessionNumber: sessionNumber,
            platform: platform,
            weightClass: weightClass,
            startTime: startTime,
            weighInTime: weighInTime,
            date: date
        )
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "Session \(sessionNumber)",
            subtitle: "\(scheduleLine)"
        )
    }

    var scheduleLine: String {
        SessionLine.text(platform: platform, day: dayLabel, startTime: startTime, weightClass: weightClass)
    }

    init(shared session: SharedSavedSession, fallbackMeet: String) {
        self.id = session.stableID
        self.meet = session.meet ?? fallbackMeet
        self.sessionNumber = session.sessionNumber
        self.platform = session.platform
        self.weightClass = session.weightClass
        self.startTime = session.startTime
        self.weighInTime = session.weighInTime
        self.date = session.date
        self.dayLabel = session.dayLabel
        self.detailLine = session.detailLine
        self.url = session.url
    }
}

struct CompDataRowEntity: AppEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Competition Data Row")
    static var defaultQuery = CompDataRowQuery()

    var id: String
    var category: String
    var leading: String
    var title: String
    var subtitle: String?
    var trailing: String?

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "\(title.isEmpty ? leading : title)",
            subtitle: "\(subtitle ?? trailing ?? category)"
        )
    }
}
