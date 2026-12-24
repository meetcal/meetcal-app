import Foundation
import React
import WatchConnectivity

@objc(WatchSync)
final class WatchSync: RCTEventEmitter, WCSessionDelegate {
    private static let snapshotKey = "snapshot"
    private static let changesKey = "changes"
    private static let changesEvent = "WatchChanges"

    private let queue = DispatchQueue(label: "com.memohnsen.meetcal.watch-sync")
    private var latestSnapshot: String?
    private var hasListeners = false

    override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    override static func requiresMainQueueSetup() -> Bool {
        false
    }

    override func supportedEvents() -> [String] {
        [Self.changesEvent]
    }

    override func startObserving() {
        queue.async { self.hasListeners = true }
    }

    override func stopObserving() {
        queue.async { self.hasListeners = false }
    }

    @objc(updateSnapshot:)
    func updateSnapshot(_ snapshot: String) {
        queue.async {
            self.latestSnapshot = snapshot
            self.sendLatestSnapshot()
        }
    }

    @objc(receivedChanges:rejecter:)
    func receivedChanges(
        _ resolve: @escaping RCTPromiseResolveBlock,
        rejecter reject: @escaping RCTPromiseRejectBlock
    ) {
        guard WCSession.isSupported() else {
            resolve(nil)
            return
        }
        resolve(WCSession.default.receivedApplicationContext[Self.changesKey] as? String)
    }

    private func sendLatestSnapshot() {
        guard let latestSnapshot, WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        let message = [Self.snapshotKey: latestSnapshot]
        do {
            try session.updateApplicationContext(message)
        } catch {
            NSLog("[WatchSync] Could not send the saved sessions: %@", error.localizedDescription)
        }
        if session.isComplicationEnabled, session.remainingComplicationUserInfoTransfers > 0 {
            session.transferCurrentComplicationUserInfo(message)
        }
    }

    private func announceChanges() {
        queue.async {
            guard self.hasListeners else { return }
            self.sendEvent(withName: Self.changesEvent, body: nil)
        }
    }

    func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        if let error {
            NSLog("[WatchSync] Could not start: %@", error.localizedDescription)
            return
        }
        queue.async { self.sendLatestSnapshot() }
        announceChanges()
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        announceChanges()
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        queue.async { self.sendLatestSnapshot() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }
}
