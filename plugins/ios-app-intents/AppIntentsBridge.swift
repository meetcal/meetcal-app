import Foundation
#if canImport(React)
import React
#endif

@objc(AppIntentsBridge)
class AppIntentsBridge: NSObject {

    @objc static func requiresMainQueueSetup() -> Bool {
        return false
    }

    @objc(reindexAppEntities:rejecter:)
    func reindexAppEntities(
        _ resolve: @escaping RCTPromiseResolveBlock,
        rejecter reject: @escaping RCTPromiseRejectBlock
    ) {
        if #available(iOS 18, *) {
            Task {
                await SemanticIndexDonator.donateAll()
                resolve(nil)
            }
        } else {
            resolve(nil)
        }
    }
}
