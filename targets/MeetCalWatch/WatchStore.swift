import Foundation
import WatchConnectivity
import WatchKit
import WidgetKit

@MainActor
final class WatchStore: NSObject, ObservableObject {
    static let shared = WatchStore()

    private nonisolated static let snapshotKey = "snapshot"
    private nonisolated static let changesKey = "changes"

    @Published private(set) var state = WatchState.stored()
    var onActivated: (() -> Void)?

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func toggle(_ session: ScheduledSession) {
        update { $0.toggle(session.savedRow, meet: session.meet, at: Date()) }
        sendPendingChanges(prioritizingLatest: true)
    }

    private func receive(_ message: String?, activating: Bool = false) {
        let previous = state
        if let message, let snapshot = try? JSONDecoder().decode(WatchSnapshot.self, from: Data(message.utf8)) {
            update { $0.apply(snapshot, at: Date()) }
        }
        if activating || (!previous.pending.isEmpty && state != previous) { sendPendingChanges() }
    }

    private func update(_ change: (inout WatchState) -> Void) {
        var next = state
        change(&next)
        guard next != state else { return }
        next.store()
        state = next
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func sendPendingChanges(prioritizingLatest: Bool = false) {
        guard WCSession.default.activationState == .activated else { return }
        var next = state
        let changes = next.nextBatch(prioritizingLatest: prioritizingLatest)
        guard let data = try? JSONEncoder().encode(changes) else { return }
        do {
            try WCSession.default.updateApplicationContext([Self.changesKey: String(decoding: data, as: UTF8.self)])
            if next != state {
                next.store()
                state = next
            }
        } catch {
            NSLog("[WatchStore] Could not send changes: %@", error.localizedDescription)
        }
    }
}

extension WatchStore: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        let message = session.receivedApplicationContext[Self.snapshotKey] as? String
        Task { @MainActor in
            self.receive(message, activating: true)
            self.onActivated?()
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        guard session.isReachable else { return }
        Task { @MainActor in
            if !self.state.pending.isEmpty { self.sendPendingChanges() }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        let message = applicationContext[Self.snapshotKey] as? String
        Task { @MainActor in self.receive(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        let message = userInfo[Self.snapshotKey] as? String
        Task { @MainActor in self.receive(message) }
    }
}

final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    private static let refreshInterval: TimeInterval = 30 * 60

    private var tasksAwaitingContent: [WKRefreshBackgroundTask] = []
    private var pendingObservation: NSKeyValueObservation?

    func applicationDidFinishLaunching() {
        WatchStore.shared.onActivated = { [weak self] in self?.finishTasks() }
        WatchStore.shared.start()
        scheduleRefresh()
        guard WCSession.isSupported() else { return }
        pendingObservation = WCSession.default.observe(\.hasContentPending) { [weak self] _, _ in
            DispatchQueue.main.async { self?.finishTasks() }
        }
    }

    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        for task in backgroundTasks {
            switch task {
            case is WKApplicationRefreshBackgroundTask:
                scheduleRefresh()
                tasksAwaitingContent.append(task)
            case is WKWatchConnectivityRefreshBackgroundTask:
                tasksAwaitingContent.append(task)
            default:
                task.setTaskCompletedWithSnapshot(false)
            }
        }
        finishTasks()
    }

    private func scheduleRefresh() {
        WKApplication.shared().scheduleBackgroundRefresh(
            withPreferredDate: Date().addingTimeInterval(Self.refreshInterval),
            userInfo: nil
        ) { error in
            if let error { NSLog("[WatchStore] Could not schedule a refresh: %@", error.localizedDescription) }
        }
    }

    private func finishTasks() {
        guard WCSession.default.activationState == .activated, !WCSession.default.hasContentPending else { return }
        tasksAwaitingContent.forEach { $0.setTaskCompletedWithSnapshot(false) }
        tasksAwaitingContent.removeAll()
    }
}
