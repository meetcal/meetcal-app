import CryptoKit
import Foundation

struct WatchAnswer<Value> {
    let value: Value
    let isLastCopy: Bool
}

enum WatchAnswers {
    static func schedule(meet: String, timeZone: String?) async throws -> WatchAnswer<[ScheduledSession]> {
        try await latest("schedule", meet: meet) {
            let rows = try await MeetCalAPI.shared.schedule(meet: meet)
            return ScheduledSession.grouped(rows: rows, meet: meet, timeZone: timeZone)
        }
    }

    static func athletes(of session: ScheduledSession) async throws -> WatchAnswer<[APIAthlete]> {
        let platform = MeetCalPlatforms.key(session.platform)
        return try await latest("athletes-\(session.sessionNumber)-\(platform)", meet: session.meet) {
            try await MeetCalAPI.shared
                .sessionAthletes(meet: session.meet, sessionNumber: session.sessionNumber, platform: session.platform)
                .sorted { ($0.entry_total ?? 0) > ($1.entry_total ?? 0) }
        }
    }

    private static func latest<Value: Codable>(
        _ name: String,
        meet: String,
        load: () async throws -> Value
    ) async throws -> WatchAnswer<Value> {
        do {
            let value = try await load()
            store(value, name: name, meet: meet)
            return WatchAnswer(value: value, isLastCopy: false)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            guard let copy: Value = stored(name, meet: meet) else { throw error }
            return WatchAnswer(value: copy, isLastCopy: true)
        }
    }

    private static let root = FileManager.default
        .urls(for: .applicationSupportDirectory, in: .userDomainMask)
        .first?
        .appendingPathComponent("WatchAnswers", isDirectory: true)

    private static func fileName(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func directory(meet: String) -> URL? {
        root?.appendingPathComponent(fileName(meet), isDirectory: true)
    }

    private static func stored<Value: Decodable>(_ name: String, meet: String) -> Value? {
        guard let file = directory(meet: meet)?.appendingPathComponent(fileName(name)),
              let data = try? Data(contentsOf: file)
        else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    private static func store<Value: Encodable>(_ value: Value, name: String, meet: String) {
        guard let root, let directory = directory(meet: meet) else { return }
        do {
            removeOtherMeets(in: root, keeping: directory)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try JSONEncoder().encode(value).write(to: directory.appendingPathComponent(fileName(name)), options: .atomic)
        } catch {
            NSLog("[WatchAnswers] Could not keep a copy: %@", error.localizedDescription)
        }
    }

    private static func removeOtherMeets(in root: URL, keeping directory: URL) {
        let kept = directory.lastPathComponent
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        for folder in folders where folder.lastPathComponent != kept {
            try? FileManager.default.removeItem(at: folder)
        }
    }
}
