import Foundation

enum SharedStore {
    static let appGroupIdentifier = MeetCalShared.appGroupIdentifier

    static var defaults: UserDefaults {
        MeetCalShared.defaults
    }

    typealias Key = MeetCalShared.Key

    static var selectedMeet: String {
        MeetCalShared.selectedMeet(in: defaults)
    }

    static func savedSessions() -> [SharedSavedSession] {
        MeetCalShared.upcomingSavedSessions(in: defaults)
    }

    static var hasPremiumEntitlement: Bool {
        MeetCalShared.hasPremiumEntitlementHint(in: defaults)
    }

    static func qualifyingTotalsPayload() -> SharedDataPayload? {
        MeetCalShared.dataPayload(forKey: Key.qualifyingTotals, in: defaults)
    }

    static func standardsPayload() -> SharedDataPayload? {
        MeetCalShared.dataPayload(forKey: Key.standards, in: defaults)
    }

    static func intlRankingsPayload() -> SharedDataPayload? {
        MeetCalShared.dataPayload(forKey: Key.intlRankings, in: defaults)
    }
}
