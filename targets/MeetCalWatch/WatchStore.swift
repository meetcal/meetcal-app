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

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func toggle(_ session: ScheduledSession) {
        update { $0.toggle(session.savedRow, meet: session.meet, at: Date()) }
        sendPendingChanges()
    }

    private func receive(_ message: String?) {
        guard let message,
              let snapshot = try? JSONDecoder().decode(WatchSnapshot.self, from: Data(message.utf8))
        else { return }
        let hadPending = !state.pending.isEmpty
        update { $0.apply(snapshot) }
        if hadPending { sendPendingChanges() }
    }

    private func update(_ change: (inout WatchState) -> Void) {
        var next = state
        change(&next)
        next.store()
        state = next
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func sendPendingChanges() {
        guard WCSession.default.activationState == .activated,
              let data = try? JSONEncoder().encode(state.pendingChanges)
        else { return }
        do {
            try WCSession.default.updateApplicationContext([Self.changesKey: String(decoding: data, as: UTF8.self)])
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
            self.receive(message)
            self.sendPendingChanges()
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
    private var connectivityTasks: [WKWatchConnectivityRefreshBackgroundTask] = []
    private var pendingObservation: NSKeyValueObservation?

    func applicationDidFinishLaunching() {
        WatchStore.shared.start()
        guard WCSession.isSupported() else { return }
        pendingObservation = WCSession.default.observe(\.hasContentPending) { [weak self] _, _ in
            DispatchQueue.main.async { self?.finishConnectivityTasks() }
        }
    }

    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        for task in backgroundTasks {
            if let connectivityTask = task as? WKWatchConnectivityRefreshBackgroundTask {
                connectivityTasks.append(connectivityTask)
            } else {
                task.setTaskCompletedWithSnapshot(false)
            }
        }
        finishConnectivityTasks()
    }

    private func finishConnectivityTasks() {
        guard WCSession.default.activationState == .activated, !WCSession.default.hasContentPending else { return }
        connectivityTasks.forEach { $0.setTaskCompletedWithSnapshot(false) }
        connectivityTasks.removeAll()
    }
}
