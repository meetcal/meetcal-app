import Foundation
import AppIntents

#if canImport(CoreSpotlight)
import CoreSpotlight
import UniformTypeIdentifiers

extension SavedSessionEntity: IndexedEntity {
    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = "Session \(sessionNumber) — \(meet)"
        var descriptionParts: [String] = [platform]
        if !weightClass.isEmpty { descriptionParts.append(weightClass) }
        if !startTime.isEmpty { descriptionParts.append(startTime) }
        attributes.contentDescription = descriptionParts.joined(separator: " • ")
        attributes.keywords = ["session", "saved", meet, platform, weightClass].filter { !$0.isEmpty }
        return attributes
    }
}

extension MeetEntity: IndexedEntity {
    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = name
        attributes.contentDescription = [dates, location].filter { !$0.isEmpty }.joined(separator: " • ")
        attributes.keywords = ["meet", "competition", name, location].filter { !$0.isEmpty }
        return attributes
    }
}

extension AthleteEntity: IndexedEntity {
    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = name
        attributes.contentDescription = indexDetail
        attributes.keywords = indexKeywords
        return attributes
    }

    var indexDetail: String {
        [weightClass, club, meet]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " • ")
    }

    var indexKeywords: [String] {
        ["athlete", "lifter", name, club ?? "", weightClass ?? ""].filter { !$0.isEmpty }
    }
}

extension SessionEntity: IndexedEntity {
    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = "Session \(sessionNumber) — \(meet)"
        attributes.contentDescription = scheduleLine
        attributes.keywords = ["session", meet, platform, weightClass ?? ""].filter { !$0.isEmpty }
        return attributes
    }
}

@available(iOS 18.4, *)
struct SemanticSavedSessionEntity: IndexedEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Saved Session")
    static var defaultQuery = SemanticSavedSessionQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: detail.map { "\($0)" })
    }

    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = title
        attributes.contentDescription = detail
        attributes.keywords = keywords
        return attributes
    }

    init(_ session: SavedSessionEntity) {
        let title = "Session \(session.sessionNumber) — \(session.meet)"
        let detail = [session.platform, session.weightClass, session.startTime]
            .filter { !$0.isEmpty }
            .joined(separator: " • ")
        let keywords = ["session", "saved", session.meet, session.platform, session.weightClass]
            .filter { !$0.isEmpty }

        self.id = session.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = keywords
        self.title = title
        self.detail = detail
    }
}

@available(iOS 18.4, *)
struct SemanticSavedSessionQuery: EntityQuery {
    func entities(for identifiers: [SemanticSavedSessionEntity.ID]) async throws -> [SemanticSavedSessionEntity] {
        let wanted = Set(identifiers)
        let selectedMeet = SharedStore.selectedMeet
        return SharedStore.savedSessions()
            .map { SavedSessionEntity(shared: $0, fallbackMeet: selectedMeet) }
            .filter { wanted.contains($0.id) }
            .map(SemanticSavedSessionEntity.init)
    }
}

@available(iOS 18.4, *)
struct SemanticMeetEntity: IndexedEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Meet")
    static var defaultQuery = SemanticMeetQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: detail.map { "\($0)" })
    }

    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = title
        attributes.contentDescription = detail
        attributes.keywords = keywords
        return attributes
    }

    init(_ meet: MeetEntity) {
        let detail = [meet.dates, meet.location].filter { !$0.isEmpty }.joined(separator: " • ")

        self.id = meet.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = ["meet", "competition", meet.name, meet.location].filter { !$0.isEmpty }
        self.title = meet.name
        self.detail = detail
    }
}

@available(iOS 18.4, *)
struct SemanticMeetQuery: EntityQuery {
    func entities(for identifiers: [SemanticMeetEntity.ID]) async throws -> [SemanticMeetEntity] {
        let wanted = Set(identifiers)
        let meets = try await MeetCalAPI.shared.meets()
        return meets
            .map { MeetEntity(api: $0) }
            .filter { wanted.contains($0.id) }
            .map(SemanticMeetEntity.init)
    }
}

@available(iOS 18.4, *)
struct SemanticAthleteEntity: IndexedEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Athlete")
    static var defaultQuery = SemanticAthleteQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: detail.map { "\($0)" })
    }

    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = title
        attributes.contentDescription = detail
        attributes.keywords = keywords
        return attributes
    }

    init(_ athlete: AthleteEntity) {
        self.id = athlete.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = athlete.indexKeywords
        self.title = athlete.name
        self.detail = athlete.indexDetail
    }
}

@available(iOS 18.4, *)
struct SemanticAthleteQuery: EntityQuery {
    func entities(for identifiers: [SemanticAthleteEntity.ID]) async throws -> [SemanticAthleteEntity] {
        try await AthleteQuery().entities(for: identifiers)
            .map(SemanticAthleteEntity.init)
    }
}

@available(iOS 18.4, *)
struct SemanticSessionEntity: IndexedEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Session")
    static var defaultQuery = SemanticSessionQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: detail.map { "\($0)" })
    }

    var attributeSet: CSSearchableItemAttributeSet {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
        attributes.title = title
        attributes.contentDescription = detail
        attributes.keywords = keywords
        return attributes
    }

    init(_ session: SessionEntity) {
        let title = "Session \(session.sessionNumber) — \(session.meet)"
        let detail = session.scheduleLine
        let keywords = ["session", session.meet, session.platform, session.weightClass ?? ""]
            .filter { !$0.isEmpty }

        self.id = session.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = keywords
        self.title = title
        self.detail = detail
    }
}

@available(iOS 18.4, *)
struct SemanticSessionQuery: EntityQuery {
    func entities(for identifiers: [SemanticSessionEntity.ID]) async throws -> [SemanticSessionEntity] {
        try await SessionQuery.sessions(withIDs: identifiers)
            .map(SemanticSessionEntity.init)
    }
}

enum SemanticIndexDonator {
    static let maxDonatedMeets = 25
    static let maxDonatedAthletes = 2_000

    static func donateAll() async {
        await DonationQueue.shared.enqueue().value
    }

    fileprivate static func replaceIndex() async {
        guard CSSearchableIndex.isIndexingAvailable() else { return }
        let index = CSSearchableIndex.default()

        let selectedMeet = SharedStore.selectedMeet
        let savedSessions = SharedStore.savedSessions().map {
            SavedSessionEntity(shared: $0, fallbackMeet: selectedMeet)
        }

        var sessions: [SessionEntity] = []
        var athletes: [AthleteEntity] = []
        let meets: [MeetEntity]
        do {
            if !selectedMeet.isEmpty {
                sessions = try await SessionQuery.sessions(forMeet: selectedMeet)
                let roster = (try? await MeetCalAPI.shared.athletes(meet: selectedMeet)) ?? []
                athletes = Array(AthleteQuery.uniqueAthletes(roster).prefix(maxDonatedAthletes))
            }
            let apiMeets = try await MeetCalAPI.shared.meets()
            meets = apiMeets.prefix(maxDonatedMeets).map { MeetEntity(api: $0) }
        } catch {
            await replace(savedSessions: savedSessions, in: index)
            return
        }

        try? await index.deleteAllSearchableItems()

        await replace(savedSessions: savedSessions, in: index)

        if !sessions.isEmpty {
            if #available(iOS 18.4, *) {
                try? await index.indexAppEntities(sessions.map(SemanticSessionEntity.init))
            } else {
                try? await index.indexAppEntities(sessions)
            }
        }

        if !athletes.isEmpty {
            if #available(iOS 18.4, *) {
                try? await index.indexAppEntities(athletes.map(SemanticAthleteEntity.init))
            } else {
                try? await index.indexAppEntities(athletes)
            }
        }

        if !meets.isEmpty {
            if #available(iOS 18.4, *) {
                try? await index.indexAppEntities(meets.map(SemanticMeetEntity.init))
            } else {
                try? await index.indexAppEntities(meets)
            }
        }
    }

    private static func replace(savedSessions: [SavedSessionEntity], in index: CSSearchableIndex) async {
        if #available(iOS 18.4, *) {
            try? await index.deleteAppEntities(ofType: SemanticSavedSessionEntity.self)
        }
        try? await index.deleteAppEntities(ofType: SavedSessionEntity.self)
        guard !savedSessions.isEmpty else { return }
        if #available(iOS 18.4, *) {
            try? await index.indexAppEntities(savedSessions.map(SemanticSavedSessionEntity.init))
        } else {
            try? await index.indexAppEntities(savedSessions)
        }
    }
}

private actor DonationQueue {
    static let shared = DonationQueue()

    private var tail: Task<Void, Never>?
    private var latestRequest = 0

    func enqueue() -> Task<Void, Never> {
        latestRequest += 1
        let request = latestRequest
        let previous = tail
        let task = Task {
            await previous?.value
            guard self.isLatest(request) else { return }
            await SemanticIndexDonator.replaceIndex()
        }
        tail = task
        return task
    }

    private func isLatest(_ request: Int) -> Bool {
        request == latestRequest
    }
}

#else

enum SemanticIndexDonator {
    static func donateAll() async {}
}

#endif
