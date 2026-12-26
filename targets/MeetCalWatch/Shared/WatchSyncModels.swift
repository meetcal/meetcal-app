import Foundation

struct WatchSnapshot: Codable, Equatable {
    let sent_at_ms: Double
    let user_id: String?
    let selected_meet: String?
    let time_zone: String?
    let saved_sessions: [MeetCalSharedSavedSessionRow]
    let handled_changes: [String]

    func wasSentAfter(_ now: Date) -> Bool {
        sent_at_ms > now.timeIntervalSince1970 * 1000
    }
}

struct WatchChange: Codable, Equatable {
    enum Op: String, Codable {
        case save
        case remove
    }

    let id: String
    let user_id: String
    let op: Op
    let meet: String
    let session_number: Int
    let platform: String
    let changed_at_ms: Double
}

struct WatchSessionKey: Hashable {
    let meet: String
    let sessionNumber: Int
    let platform: String

    init(meet: String, sessionNumber: Int, platform: String) {
        self.meet = meet
        self.sessionNumber = sessionNumber
        self.platform = MeetCalPlatforms.key(platform)
    }
}

struct WatchPendingChange: Codable, Equatable {
    let change: WatchChange
    let row: MeetCalSharedSavedSessionRow

    var key: WatchSessionKey {
        WatchSessionKey(meet: change.meet, sessionNumber: change.session_number, platform: change.platform)
    }
}

struct WatchState: Codable, Equatable {
    private static let storageKey = "watchState"
    static let changeBatchSize = 100
    private static let maxShownStarts = 24

    private(set) var snapshot: WatchSnapshot?
    private(set) var pending: [WatchPendingChange] = []

    var userID: String? { snapshot?.user_id }

    var selectedMeet: String? {
        guard let meet = snapshot?.selected_meet, !meet.isEmpty else { return nil }
        return meet
    }

    var pendingChanges: [WatchChange] { pending.prefix(Self.changeBatchSize).map(\.change) }

    mutating func nextBatch(prioritizingLatest: Bool = false) -> [WatchChange] {
        guard pending.count > Self.changeBatchSize else { return pendingChanges }
        if prioritizingLatest, let latest = pending.popLast() {
            pending.insert(latest, at: 0)
        }
        let batch = Array(pending.prefix(Self.changeBatchSize))
        pending.removeFirst(batch.count)
        pending.append(contentsOf: batch)
        return batch.map(\.change)
    }

    static func stored(in defaults: UserDefaults = MeetCalShared.defaults) -> WatchState {
        guard let data = defaults.data(forKey: storageKey),
              let state = try? JSONDecoder().decode(WatchState.self, from: data)
        else { return WatchState() }
        return state
    }

    func store(in defaults: UserDefaults = MeetCalShared.defaults) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults.set(data, forKey: Self.storageKey)
    }

    func savedSessions() -> [MeetCalSharedSavedSession] {
        guard let snapshot, let meet = selectedMeet else { return [] }
        var rows: [WatchSessionKey: MeetCalSharedSavedSessionRow] = [:]
        for row in snapshot.saved_sessions { rows[Self.key(of: row, meet: meet)] = row }
        for waiting in pending where waiting.change.meet == meet {
            rows[waiting.key] = waiting.change.op == .save ? waiting.row : nil
        }
        return rows.values
            .map { MeetCalSharedSavedSession(row: $0) }
            .sorted { lhs, rhs in
                let lhsStart = lhs.startAt ?? .distantFuture
                let rhsStart = rhs.startAt ?? .distantFuture
                if lhsStart != rhsStart { return lhsStart < rhsStart }
                if lhs.sessionNumber != rhs.sessionNumber { return lhs.sessionNumber < rhs.sessionNumber }
                return MeetCalPlatforms.precedes(lhs.platform, rhs.platform)
            }
    }

    func upcomingSessions(at now: Date) -> [MeetCalSharedSavedSession] {
        savedSessions().filter { !$0.hasStarted(at: now) }
    }

    func displayChanges(after now: Date) -> [Date] {
        let starts = upcomingSessions(at: now).compactMap(\.startAt).prefix(Self.maxShownStarts)
        let countdowns = starts.map { $0.addingTimeInterval(-WatchCountdown.window) }
        return Set(starts + countdowns).filter { $0 > now }.sorted()
    }

    func isSaved(_ key: WatchSessionKey) -> Bool {
        if let waiting = pending.first(where: { $0.key == key }) { return waiting.change.op == .save }
        guard let snapshot, selectedMeet == key.meet else { return false }
        return snapshot.saved_sessions.contains { Self.key(of: $0, meet: key.meet) == key }
    }

    func isWaiting(_ key: WatchSessionKey) -> Bool {
        pending.contains { $0.key == key }
    }

    mutating func apply(_ received: WatchSnapshot, at now: Date) {
        if let snapshot, received.sent_at_ms < snapshot.sent_at_ms, !snapshot.wasSentAfter(now) { return }
        snapshot = received
        let handled = Set(received.handled_changes)
        pending.removeAll { handled.contains($0.change.id) || $0.change.user_id != received.user_id }
    }

    mutating func toggle(_ row: MeetCalSharedSavedSessionRow, meet: String, at now: Date) {
        guard let userID else { return }
        let key = WatchSessionKey(meet: meet, sessionNumber: row.session_number, platform: row.platform)
        let op: WatchChange.Op = isSaved(key) ? .remove : .save
        pending.removeAll { $0.key == key }
        pending.append(WatchPendingChange(
            change: WatchChange(
                id: UUID().uuidString,
                user_id: userID,
                op: op,
                meet: meet,
                session_number: row.session_number,
                platform: row.platform,
                changed_at_ms: (now.timeIntervalSince1970 * 1000).rounded()
            ),
            row: row
        ))
    }

    private static func key(of row: MeetCalSharedSavedSessionRow, meet: String) -> WatchSessionKey {
        WatchSessionKey(meet: row.meet ?? meet, sessionNumber: row.session_number, platform: row.platform)
    }
}

enum WatchCountdown {
    static let window: TimeInterval = 24 * 60 * 60

    static func range(to start: Date?, timeZone: String?, from now: Date) -> ClosedRange<Date>? {
        guard timeZone != nil, let start, start > now, start.timeIntervalSince(now) <= window else { return nil }
        return now...start
    }
}
