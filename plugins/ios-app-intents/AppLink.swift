import AppIntents
import UIKit

enum AppLinkError: Error, CustomLocalizedStringResourceConvertible {
    case notOpened

    var localizedStringResource: LocalizedStringResource {
        "MeetCal couldn't open that screen. Open MeetCal, then try again."
    }
}

@MainActor
enum AppLink {
    private static let maxAttempts = 100
    private static let retryDelay = Duration.milliseconds(100)

    static func open(_ url: URL) async throws {
        for _ in 0..<maxAttempts {
            if hasForegroundScene, await UIApplication.shared.open(url) { return }
            try await Task.sleep(for: retryDelay)
        }
        throw AppLinkError.notOpened
    }

    private static var hasForegroundScene: Bool {
        UIApplication.shared.connectedScenes.contains {
            $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        }
    }
}
