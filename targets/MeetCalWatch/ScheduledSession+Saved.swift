import Foundation

extension ScheduledSession {
    init(saved session: MeetCalSharedSavedSession, meet: String, timeZone: String?) {
        self.init(
            meet: session.meet ?? meet,
            sessionNumber: session.sessionNumber,
            platform: session.platform,
            weightClass: session.weightClass,
            startTime: session.startTime,
            weighInTime: session.weighInTime,
            date: session.date,
            timeZone: timeZone,
            startsAt: session.startAt
        )
    }

    var key: WatchSessionKey {
        WatchSessionKey(meet: meet, sessionNumber: sessionNumber, platform: platform)
    }

    var dayLabel: String {
        APIDayFormat.short(date) ?? date
    }

    var startLabel: String {
        guard let startsAt, let timeZone else { return startTime.isEmpty ? "TBD" : startTime }
        return MeetLocalTime.spoken(startsAt, timeZone: timeZone)
    }

    var savedRow: MeetCalSharedSavedSessionRow {
        MeetCalSharedSavedSessionRow(
            id: nil,
            meet: meet,
            platform: platform,
            platformColor: nil,
            session_number: sessionNumber,
            start_time: startTime,
            start_at_ms: startsAt.map { $0.timeIntervalSince1970 * 1000 },
            weigh_in_time: weighInTime,
            weight_class: weightClass,
            date: date,
            day_label: APIDayFormat.short(date),
            time_zone: timeZone,
            url: nil
        )
    }
}
