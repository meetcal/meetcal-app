import Foundation

func checkWatchSync() throws {
    let data = try Data(contentsOf: URL(fileURLWithPath: "scripts/siri-wire/watch.json"))
    let snapshot = try JSONDecoder().decode(WatchSnapshot.self, from: data)
    let now = Date(timeIntervalSince1970: 10)
    let meet = "Test Meet"
    let lateKey = WatchSessionKey(meet: meet, sessionNumber: 101, platform: " RED ")
    let rows = (1...101).map { number in
        MeetCalSharedSavedSessionRow(
            id: nil, meet: nil, platform: "Red", platformColor: nil, session_number: number,
            start_time: "9:00 AM", start_at_ms: 1781967600000, weigh_in_time: "7:00 AM", weight_class: "89kg",
            date: "2026-06-20", day_label: "Sat, Jun 20", time_zone: nil, url: nil
        )
    }
    try require(snapshot.saved_sessions == [rows[2]], "Phone session did not decode on the watch")
    func received(_ sent: Double, _ saved: [MeetCalSharedSavedSessionRow], _ handled: [String] = [], user: String? = "user_1") -> WatchSnapshot {
        WatchSnapshot(
            sent_at_ms: sent, user_id: user, selected_meet: meet, time_zone: snapshot.time_zone,
            saved_sessions: saved, handled_changes: handled
        )
    }

    var state = WatchState()
    state.apply(received(1000, []), at: now)
    for row in rows { state.toggle(row, meet: meet, at: now) }
    try require(state.pendingChanges.count == 100, "Waiting edits must travel in bounded messages")
    try require(state.pendingChanges.first?.session_number == 1, "The oldest edit fell off the queue")
    try require(state.isWaiting(lateKey) && state.isSaved(lateKey), "The last save was lost")
    try require(state.savedSessions().map(\.sessionNumber) == Array(1...101), "All waiting edits should be visible")

    let suite = "watch-sync-test-\(UUID().uuidString)"
    guard let defaults = UserDefaults(suiteName: suite) else { throw Failure(description: "Test defaults unavailable") }
    defer { defaults.removePersistentDomain(forName: suite) }
    state.store(in: defaults)
    state = WatchState.stored(in: defaults)
    var waiting = state
    let first = waiting.nextBatch().map(\.id)
    waiting.apply(received(1500, []), at: now)
    waiting.store(in: defaults)
    waiting = WatchState.stored(in: defaults)
    try require(waiting.pending.count == 101, "An empty acknowledgement lost waiting edits")
    try require(waiting.nextBatch().first?.session_number == 101, "A blocked meet starved the next batch on restart")
    var partial = state
    _ = partial.nextBatch()
    partial.apply(received(1600, [rows[0]], [first[0]]), at: now)
    try require(partial.pending.count == 100 && partial.nextBatch().first?.session_number == 101,
                "A partial acknowledgement kept a later edit out of the next batch")
    var latest = state
    try require(latest.nextBatch(prioritizingLatest: true).first?.session_number == 101, "A new toggle must reach the phone immediately")
    let handled = state.nextBatch().map(\.id)
    state.apply(received(2000, Array(rows.prefix(100)), handled), at: now)
    try require(state.pendingChanges.map(\.session_number) == [101], "The next batch did not survive restart")
    let last = state.pendingChanges.map(\.id)
    state.apply(received(1500, [], last), at: now)
    try require(state.pendingChanges.map(\.id) == last, "An older snapshot acknowledged a later change")
    state.apply(received(3000, rows, last), at: now)
    try require(state.pending.isEmpty && state.isSaved(lateKey), "The 101st acknowledged row is missing")
    state.toggle(rows[100], meet: meet, at: now)
    try require(state.pendingChanges.first?.op == .remove && !state.isSaved(lateKey), "The 101st row toggled the wrong way")
    let removed = state.pendingChanges.map(\.id)
    state.toggle(rows[100], meet: meet, at: now)
    state.apply(received(4000, [], removed), at: now)
    try require(state.pending.count == 1 && state.isSaved(lateKey), "An old acknowledgement erased the latest edit")
    state.apply(received(5000, [], user: "user_2"), at: now)
    try require(state.pending.isEmpty && state.savedSessions().isEmpty, "Waiting edits crossed accounts")
}
