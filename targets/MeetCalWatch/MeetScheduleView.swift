import SwiftUI

struct MeetScheduleView: View {
    private enum Phase {
        case loading
        case failed
        case shown(WatchAnswer<[ScheduledSession]>)
    }

    private static let anywhereOnEarth = TimeZone(secondsFromGMT: -12 * 60 * 60) ?? .gmt
    private static let belowDayHeading = UnitPoint(x: 0.5, y: 0.2)

    let meet: String
    let timeZone: String?
    @EnvironmentObject private var store: WatchStore
    @Environment(\.scenePhase) private var scenePhase
    @State private var phase = Phase.loading
    @State private var hasOpened = false

    var body: some View {
        content
            .task(id: scenePhase) {
                if scenePhase == .active { await load() }
            }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            ProgressView()
        case .failed:
            WatchMessageView(systemImage: "wifi.slash", message: "Could not load the schedule.") {
                Task { await load() }
            }
        case .shown(let answer) where answer.value.isEmpty:
            WatchMessageView(systemImage: "calendar", message: "No schedule for this meet yet")
        case .shown(let answer):
            schedule(answer)
        }
    }

    private func schedule(_ answer: WatchAnswer<[ScheduledSession]>) -> some View {
        let days = Dictionary(grouping: answer.value, by: \.date)
        let dates = days.keys.sorted()
        let saved = Set(store.state.savedSessions().map {
            ScheduledSession(saved: $0, meet: meet, timeZone: timeZone).key
        })
        return ScrollViewReader { proxy in
            List {
                if answer.isLastCopy { LastCopyNote() }
                ForEach(dates, id: \.self) { date in
                    Section(APIDayFormat.short(date) ?? date) {
                        ForEach(days[date] ?? [], id: \.key) { session in
                            NavigationLink(value: session) {
                                SessionRow(
                                    session: session,
                                    isWaiting: store.state.isWaiting(session.key),
                                    trailing: .start(isSaved: saved.contains(session.key))
                                )
                            }
                        }
                    }
                    .id(date)
                }
            }
            .onAppear {
                guard !hasOpened else { return }
                hasOpened = true
                if let day = openingDate(dates), day != dates.first { proxy.scrollTo(day, anchor: Self.belowDayHeading) }
            }
        }
    }

    private func openingDate(_ dates: [String]) -> String? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone.flatMap { TimeZone(identifier: $0) } ?? Self.anywhereOnEarth
        let today = calendar.dateComponents([.year, .month, .day], from: Date())
        let key = HistoryCutoff.format(year: today.year ?? 1970, month: today.month ?? 1, day: today.day ?? 1)
        return dates.first { $0 >= key } ?? dates.last
    }

    private func load() async {
        do {
            phase = .shown(try await WatchAnswers.schedule(meet: meet, timeZone: timeZone))
        } catch is CancellationError {
            return
        } catch {
            if case .shown = phase { return }
            phase = .failed
        }
    }
}
