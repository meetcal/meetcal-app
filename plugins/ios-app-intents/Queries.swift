import Foundation
import AppIntents

struct SavedSessionQuery: EnumerableEntityQuery {
    func allEntities() async throws -> [SavedSessionEntity] {
        let selectedMeet = SharedStore.selectedMeet
        return SharedStore.savedSessions().map {
            SavedSessionEntity(shared: $0, fallbackMeet: selectedMeet)
        }
    }

    func entities(for identifiers: [SavedSessionEntity.ID]) async throws -> [SavedSessionEntity] {
        let all = try await allEntities()
        let wanted = Set(identifiers)
        return all.filter { wanted.contains($0.id) }
    }

    func suggestedEntities() async throws -> [SavedSessionEntity] {
        try await allEntities()
    }
}

struct MeetQuery: EntityStringQuery {
    func entities(for identifiers: [MeetEntity.ID]) async throws -> [MeetEntity] {
        let meets = try await MeetCalAPI.shared.meets()
        let wanted = Set(identifiers)
        return meets
            .map { MeetEntity(api: $0) }
            .filter { wanted.contains($0.id) }
    }

    func entities(matching string: String) async throws -> [MeetEntity] {
        let meets = try await MeetCalAPI.shared.meets()
        let needle = string.lowercased()
        return meets
            .map { MeetEntity(api: $0) }
            .filter { needle.isEmpty || $0.name.lowercased().contains(needle) || $0.location.lowercased().contains(needle) }
    }

    func suggestedEntities() async throws -> [MeetEntity] {
        let meets = try await MeetCalAPI.shared.meets()
        return meets.prefix(10).map { MeetEntity(api: $0) }
    }
}

struct AthleteQuery: EntityStringQuery {
    func entities(for identifiers: [AthleteEntity.ID]) async throws -> [AthleteEntity] {
        let meet = SharedStore.selectedMeet
        var onStartList: [AthleteEntity] = []
        if !meet.isEmpty {
            onStartList = Self.uniqueAthletes((try? await MeetCalAPI.shared.athletes(meet: meet)) ?? [])
        }
        let byID = Dictionary(onStartList.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return identifiers.compactMap { id in
            byID[id] ?? AthleteEntity(nameOnlyID: id)
        }
    }

    static func uniqueAthletes(_ athletes: [APIAthlete]) -> [AthleteEntity] {
        var seen = Set<String>()
        return athletes
            .map { AthleteEntity(api: $0) }
            .filter { seen.insert($0.id).inserted }
    }

    func entities(matching string: String) async throws -> [AthleteEntity] {
        let found = try await Self.matches(string)
        let spoken = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !spoken.isEmpty, !found.contains(where: { Self.sameName($0.name, spoken) }) else { return found }
        return found + [AthleteEntity(named: spoken)]
    }

    static func sameName(_ lhs: String, _ rhs: String) -> Bool {
        normalizedName(lhs) == normalizedName(rhs)
    }

    static func normalizedName(_ name: String) -> String {
        name.precomposedStringWithCanonicalMapping
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .lowercased()
    }

    static func matches(_ string: String) async throws -> [AthleteEntity] {
        let needle = string.lowercased()
        let meet = SharedStore.selectedMeet

        if !meet.isEmpty {
            let athletes = try await MeetCalAPI.shared.athletes(meet: meet)
            let matches = athletes
                .map { AthleteEntity(api: $0) }
                .filter { $0.name.lowercased().contains(needle) }
            var best: [String: AthleteEntity] = [:]
            var order: [String] = []
            for match in matches {
                let key = match.name.lowercased()
                if let existing = best[key] {
                    if existing.sessionNumber == nil, match.sessionNumber != nil {
                        best[key] = match
                    }
                } else {
                    best[key] = match
                    order.append(key)
                }
            }
            let deduped = order.compactMap { best[$0] }
            if !deduped.isEmpty { return deduped }
        }

        guard !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        let response = try await MeetCalAPI.shared.search(string)
        let names =
            [response.matched_name].compactMap { $0 }
            + (response.suggestions ?? [])
            + (response.results?.compactMap { $0.name } ?? [])
        var seen = Set<String>()
        return names.compactMap { name -> AthleteEntity? in
            guard seen.insert(name.lowercased()).inserted else { return nil }
            return AthleteEntity(named: name)
        }
    }

    func suggestedEntities() async throws -> [AthleteEntity] {
        let meet = SharedStore.selectedMeet
        guard !meet.isEmpty else { return [] }
        let athletes = try await MeetCalAPI.shared.athletes(meet: meet)
        return athletes.prefix(10).map { AthleteEntity(api: $0) }
    }
}

struct SessionQuery: EntityStringQuery {
    static func makeID(meet: String, sessionNumber: Int, platform: String) -> String {
        "\(meet)||\(sessionNumber)||\(platform)"
    }

    static func meet(fromID id: String) -> String? {
        let parts = id.components(separatedBy: "||")
        guard parts.count >= 3, Int(parts[parts.count - 2]) != nil else { return nil }
        let meet = parts.dropLast(2).joined(separator: "||")
        return meet.isEmpty ? nil : meet
    }

    static func sessions(withIDs identifiers: [String]) async throws -> [SessionEntity] {
        var meets: [String] = []
        for id in identifiers {
            if let meet = meet(fromID: id), !meets.contains(meet) { meets.append(meet) }
        }
        let wanted = Set(identifiers)
        var found: [SessionEntity] = []
        var firstError: Error?
        for meet in meets {
            do {
                found += try await sessions(forMeet: meet).filter { wanted.contains($0.id) }
            } catch {
                firstError = firstError ?? error
            }
        }
        if found.isEmpty, let firstError { throw firstError }
        return found
    }

    static func sessions(forMeet meet: String) async throws -> [SessionEntity] {
        async let details = try? MeetCalAPI.shared.meetDetails(meet: meet)
        let rows = try await MeetCalAPI.shared.schedule(meet: meet)
        let timeZone = await details?.time_zone
        var firstRows: [String: APIScheduleRow] = [:]
        var weightClasses: [String: [String]] = [:]
        for row in rows {
            let key = makeID(meet: meet, sessionNumber: row.session_id, platform: row.platform)
            if firstRows[key] == nil { firstRows[key] = row }
            let listed = weightClasses[key, default: []]
            if !listed.contains(row.weight_class) {
                weightClasses[key] = listed + [row.weight_class]
            }
        }
        let grouped = firstRows.map { key, row in
            SessionEntity(
                id: key,
                meet: meet,
                sessionNumber: row.session_id,
                platform: row.platform,
                weightClass: weightClasses[key]?.joined(separator: ", "),
                startTime: APITimeFormat.display(row.start_time),
                weighInTime: row.weigh_in_time.map(APITimeFormat.display),
                date: row.date,
                timeZone: timeZone,
                startsAt: MeetLocalTime.instant(date: row.date, time: row.start_time, timeZone: timeZone)
            )
        }
        return grouped.sorted { lhs, rhs in
            let lhsDate = lhs.date ?? ""
            let rhsDate = rhs.date ?? ""
            if lhsDate != rhsDate { return lhsDate < rhsDate }
            if lhs.sessionNumber != rhs.sessionNumber { return lhs.sessionNumber < rhs.sessionNumber }
            return lhs.platform < rhs.platform
        }
    }

    func entities(for identifiers: [SessionEntity.ID]) async throws -> [SessionEntity] {
        try await Self.sessions(withIDs: identifiers)
    }

    func entities(matching string: String) async throws -> [SessionEntity] {
        let meet = SharedStore.selectedMeet
        guard !meet.isEmpty else { return [] }
        let all = try await Self.sessions(forMeet: meet)
        let needle = string.lowercased()
        return all.filter {
            needle.isEmpty
                || "\($0.sessionNumber)".contains(needle)
                || $0.platform.lowercased().contains(needle)
                || ($0.weightClass?.lowercased().contains(needle) ?? false)
        }
    }

    func suggestedEntities() async throws -> [SessionEntity] {
        let meet = SharedStore.selectedMeet
        guard !meet.isEmpty else { return [] }
        return try await Self.sessions(forMeet: meet)
    }
}

struct CompDataRowQuery: EnumerableEntityQuery {
    func allEntities() async throws -> [CompDataRowEntity] {
        []
    }

    func entities(for identifiers: [CompDataRowEntity.ID]) async throws -> [CompDataRowEntity] {
        []
    }

    func suggestedEntities() async throws -> [CompDataRowEntity] {
        []
    }
}
