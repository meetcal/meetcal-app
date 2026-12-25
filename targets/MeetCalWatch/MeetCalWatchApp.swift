import SwiftUI

@main
struct MeetCalWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchAppDelegate.self) private var appDelegate
    @StateObject private var store = WatchStore.shared

    var body: some Scene {
        WindowGroup {
            WatchRootView()
                .environmentObject(store)
        }
    }
}

struct WatchRootView: View {
    private enum Page {
        case saved
        case schedule
    }

    @EnvironmentObject private var store: WatchStore
    @State private var path: [ScheduledSession] = []
    @State private var page = Page.saved

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if store.state.snapshot == nil {
                    WatchMessageView(systemImage: "iphone", message: "Open MeetCal on your iPhone to get started.")
                } else if let meet = store.state.selectedMeet {
                    TabView(selection: $page) {
                        SavedSessionsView(meet: meet).tag(Page.saved)
                        MeetScheduleView(meet: meet, timeZone: store.state.snapshot?.time_zone)
                            .id([meet, store.state.snapshot?.time_zone])
                            .tag(Page.schedule)
                    }
                    .tabViewStyle(.page)
                    .navigationTitle(page == .saved ? "Saved" : "Schedule")
                } else {
                    WatchMessageView(systemImage: "calendar", message: "Choose a meet in MeetCal on your iPhone.")
                }
            }
            .navigationDestination(for: ScheduledSession.self) { session in
                SessionDetailView(session: session)
            }
        }
        .onOpenURL(perform: open)
        .onChange(of: store.state.selectedMeet) { path = [] }
    }

    private func open(_ url: URL) {
        page = .saved
        guard let meet = store.state.selectedMeet, let key = WatchDeepLink.sessionKey(from: url) else { return }
        let linked = store.state.savedSessions()
            .map { ScheduledSession(saved: $0, meet: meet, timeZone: store.state.snapshot?.time_zone) }
            .first { $0.key == key }
        path = linked.map { [$0] } ?? []
    }
}

enum WatchDeepLink {
    static func sessionKey(from url: URL) -> WatchSessionKey? {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? {
            items.first { $0.name == name }?.value
        }
        guard let meet = value("meet"),
              let number = value("sessionNumber").flatMap({ Int($0) }),
              let platform = value("platform")
        else { return nil }
        return WatchSessionKey(meet: meet, sessionNumber: number, platform: platform)
    }
}
