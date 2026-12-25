import Foundation

struct ScheduledSession: Codable, Hashable {
    let meet: String
    let sessionNumber: Int
    let platform: String
    let weightClass: String
    let startTime: String
    let weighInTime: String?
    let date: String
    let timeZone: String?
    let startsAt: Date?

    static func grouped(rows: [APIScheduleRow], meet: String, timeZone: String?) -> [ScheduledSession] {
        struct PlatformSession: Hashable {
            let number: Int
            let platform: String
        }
        let rowsBySession = Dictionary(grouping: rows) {
            PlatformSession(number: $0.session_id, platform: $0.platform)
        }
        return rowsBySession.values
            .compactMap { rows -> ScheduledSession? in
                guard let first = rows.first else { return nil }
                var weightClasses: [String] = []
                for row in rows where !weightClasses.contains(row.weight_class) {
                    weightClasses.append(row.weight_class)
                }
                return ScheduledSession(
                    meet: meet,
                    sessionNumber: first.session_id,
                    platform: first.platform,
                    weightClass: weightClasses.joined(separator: ", "),
                    startTime: APITimeFormat.display(first.start_time),
                    weighInTime: first.weigh_in_time.map(APITimeFormat.display),
                    date: first.date,
                    timeZone: timeZone,
                    startsAt: MeetLocalTime.instant(date: first.date, time: first.start_time, timeZone: timeZone)
                )
            }
            .sorted { lhs, rhs in
                if lhs.date != rhs.date { return lhs.date < rhs.date }
                if lhs.sessionNumber != rhs.sessionNumber { return lhs.sessionNumber < rhs.sessionNumber }
                return MeetCalPlatforms.precedes(lhs.platform, rhs.platform)
            }
    }
}
