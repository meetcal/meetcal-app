import Foundation
import AppIntents

#if canImport(CoreSpotlight)
import CoreSpotlight
import UniformTypeIdentifiers

protocol SpotlightItem: IndexedEntity {
    var spotlightTitle: String { get }
    var spotlightDetail: String { get }
    var spotlightKeywords: [String] { get }
}

extension SpotlightItem {
    var attributeSet: CSSearchableItemAttributeSet {
        spotlightAttributes(title: spotlightTitle, detail: spotlightDetail, keywords: spotlightKeywords)
    }
}

private func spotlightAttributes(title: String, detail: String?, keywords: [String]) -> CSSearchableItemAttributeSet {
    let attributes = CSSearchableItemAttributeSet(contentType: UTType.text)
    attributes.title = title
    attributes.contentDescription = detail
    attributes.keywords = keywords.filter { !$0.isEmpty }
    return attributes
}

private func spotlightLine(_ parts: [String?]) -> String {
    parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " • ")
}

extension SavedSessionEntity: SpotlightItem {
    var spotlightTitle: String { "Session \(sessionNumber) — \(meet)" }
    var spotlightDetail: String { spotlightLine([platform, weightClass, startTime]) }
    var spotlightKeywords: [String] { ["session", "saved", meet, platform, weightClass] }
}

extension MeetEntity: SpotlightItem {
    var spotlightTitle: String { name }
    var spotlightDetail: String { spotlightLine([dates, location]) }
    var spotlightKeywords: [String] { ["meet", "competition", name, location] }
}

extension AthleteEntity: SpotlightItem {
    var spotlightTitle: String { name }
    var spotlightDetail: String { spotlightLine([weightClass, club, meet]) }
    var spotlightKeywords: [String] { ["athlete", "lifter", name, club ?? "", weightClass ?? ""] }
}

extension SessionEntity: SpotlightItem {
    var spotlightTitle: String { "Session \(sessionNumber) — \(meet)" }
    var spotlightDetail: String { scheduleLine }
    var spotlightKeywords: [String] { ["session", meet, platform, weightClass ?? ""] }
}

@available(iOS 18.4, *)
protocol SemanticEntity: IndexedEntity {
    var title: String { get }
    var detail: String? { get }
    var keywords: [String] { get }
}

@available(iOS 18.4, *)
extension SemanticEntity {
    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: detail.map { "\($0)" })
    }

    var attributeSet: CSSearchableItemAttributeSet {
        spotlightAttributes(title: title, detail: detail, keywords: keywords)
    }
}

@available(iOS 18.4, *)
struct SemanticSavedSessionEntity: SemanticEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Saved Session")
    static var defaultQuery = SemanticSavedSessionQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    init(_ session: SavedSessionEntity) {
        self.id = session.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = session.spotlightKeywords
        self.title = session.spotlightTitle
        self.detail = session.spotlightDetail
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
struct SemanticMeetEntity: SemanticEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Meet")
    static var defaultQuery = SemanticMeetQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    init(_ meet: MeetEntity) {
        self.id = meet.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = meet.spotlightKeywords
        self.title = meet.spotlightTitle
        self.detail = meet.spotlightDetail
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
struct SemanticAthleteEntity: SemanticEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Athlete")
    static var defaultQuery = SemanticAthleteQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    init(_ athlete: AthleteEntity) {
        self.id = athlete.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = athlete.spotlightKeywords
        self.title = athlete.spotlightTitle
        self.detail = athlete.spotlightDetail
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
struct SemanticSessionEntity: SemanticEntity, Identifiable {
    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Session")
    static var defaultQuery = SemanticSessionQuery()

    var id: String

    @Property(indexingKey: \.title)
    var title: String

    @Property(indexingKey: \.contentDescription)
    var detail: String?

    var keywords: [String]

    init(_ session: SessionEntity) {
        self.id = session.id
        self._title = EntityProperty<String>(indexingKey: \.title)
        self._detail = EntityProperty<String?>(indexingKey: \.contentDescription)
        self.keywords = session.spotlightKeywords
        self.title = session.spotlightTitle
        self.detail = session.spotlightDetail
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

    private struct Donation {
        var savedSessions: [SavedSessionEntity]
        var sessions: [SessionEntity] = []
        var athletes: [AthleteEntity] = []
        var meets: [MeetEntity] = []
    }

    fileprivate static func replaceIndex() async {
        guard CSSearchableIndex.isIndexingAvailable() else { return }
        let index = CSSearchableIndex.default()

        let selectedMeet = SharedStore.selectedMeet
        let savedSessions = SharedStore.savedSessions().map {
            SavedSessionEntity(shared: $0, fallbackMeet: selectedMeet)
        }

        var donation = Donation(savedSessions: savedSessions)
        do {
            if !selectedMeet.isEmpty {
                donation.sessions = try await SessionQuery.sessions(forMeet: selectedMeet)
                let roster = (try? await MeetCalAPI.shared.athletes(meet: selectedMeet)) ?? []
                donation.athletes = Array(AthleteQuery.uniqueAthletes(roster).prefix(maxDonatedAthletes))
            }
            let apiMeets = try await MeetCalAPI.shared.meets()
            donation.meets = apiMeets.prefix(maxDonatedMeets).map { MeetEntity(api: $0) }
            try? await index.deleteAllSearchableItems()
        } catch {
            donation = Donation(savedSessions: savedSessions)
        }

        await removeSavedSessions(from: index)
        await add(donation, to: index)
    }

    private static func removeSavedSessions(from index: CSSearchableIndex) async {
        if #available(iOS 18.4, *) {
            try? await index.deleteAppEntities(ofType: SemanticSavedSessionEntity.self)
        }
        try? await index.deleteAppEntities(ofType: SavedSessionEntity.self)
    }

    private static func add(_ donation: Donation, to index: CSSearchableIndex) async {
        if #available(iOS 18.4, *) {
            await add(donation.savedSessions.map(SemanticSavedSessionEntity.init), to: index)
            await add(donation.sessions.map(SemanticSessionEntity.init), to: index)
            await add(donation.athletes.map(SemanticAthleteEntity.init), to: index)
            await add(donation.meets.map(SemanticMeetEntity.init), to: index)
        } else {
            await add(donation.savedSessions, to: index)
            await add(donation.sessions, to: index)
            await add(donation.athletes, to: index)
            await add(donation.meets, to: index)
        }
    }

    private static func add<Entity: IndexedEntity>(_ entities: [Entity], to index: CSSearchableIndex) async {
        guard !entities.isEmpty else { return }
        try? await index.indexAppEntities(entities)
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
