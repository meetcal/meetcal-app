import SwiftUI

struct SavedSessionsView: View {
    let meet: String
    @EnvironmentObject private var store: WatchStore

    var body: some View {
        TimelineView(.explicit([.distantPast] + store.state.displayChanges(after: Date()))) { context in
            let now = max(context.date, Date())
            let upcoming = store.state.upcomingSessions(at: now).map {
                ScheduledSession(saved: $0, meet: meet, timeZone: store.state.snapshot?.time_zone)
            }
            if upcoming.isEmpty {
                WatchMessageView(systemImage: "bookmark", message: "No saved sessions")
            } else {
                List {
                    ForEach(Array(upcoming.enumerated()), id: \.element.key) { index, session in
                        NavigationLink(value: session) {
                            SessionRow(
                                session: session,
                                isWaiting: store.state.isWaiting(session.key),
                                trailing: trailing(for: session, isNext: index == 0, now: now)
                            )
                        }
                    }
                }
            }
        }
    }

    private func trailing(for session: ScheduledSession, isNext: Bool, now: Date) -> SessionRow.Trailing {
        guard isNext, let range = WatchCountdown.range(to: session.startsAt, timeZone: session.timeZone, from: now) else { return .day }
        return .countdown(range)
    }
}
