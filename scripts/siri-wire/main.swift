import Foundation

struct Failure: Error, CustomStringConvertible {
    let description: String
}

func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw Failure(description: message) }
}

typealias Object = [String: Any]

func bodies(_ function: String) throws -> [Any] {
    let file = "fixtures/wire/\(function.replacingOccurrences(of: ":", with: ".")).json"
    let data = try Data(contentsOf: URL(fileURLWithPath: file))
    guard let fixture = try JSONSerialization.jsonObject(with: data) as? Object,
          fixture["function"] as? String == function,
          let encoding = fixture["encoding"] as? String, ["value", "jsonText"].contains(encoding),
          let answers = fixture["answers"] as? [Object]
    else { throw Failure(description: "Invalid fixture: \(file)") }

    let visible = answers.filter { $0["hiddenFederations"] as? Bool != true }
    try require(!visible.isEmpty, "No Siri answers in \(file)")
    return try visible.map { answer in
        guard let body = answer["body"] else { throw Failure(description: "Missing body in \(file)") }
        return body
    }
}

func decode<T: Decodable>(_ body: Any, as type: T.Type) throws -> T {
    let data = try JSONSerialization.data(withJSONObject: body, options: [.fragmentsAllowed])
    return try JSONDecoder().decode(type, from: data)
}

var checked = Set<String>()
var answerCount = 0

func check<T: Decodable, each Argument>(
    _ function: String,
    _ method: (isolated MeetCalAPI) -> (repeat each Argument) async throws -> T,
    _ verify: ([T]) throws -> Void
) throws {
    do {
        let answers = try bodies(function).enumerated().map { index, body in
            do { return try decode(body, as: T.self) }
            catch { throw Failure(description: "answer \(index + 1): \(error)") }
        }
        try verify(answers)
        checked.insert(function)
        answerCount += answers.count
        print("PASS \(function) (\(answers.count))")
    } catch {
        throw Failure(description: "\(function): \(error)")
    }
}

func checkQueries() throws {
    try check("meets:list", MeetCalAPI.meets) { lists in
        try require(lists.joined().contains { $0.name == "2026 Wire Fixture Games" && $0.status == "ongoing" }, "Missing ongoing meet")
    }
    try check("meets:details", MeetCalAPI.meetDetails) { meets in
        try require(meets.contains { $0.venue_city == "Raleigh" && $0.time_zone == "America/New_York" }, "Missing venue or time zone")
    }
    try check("meets:upcomingEntry", MeetCalAPI.upcomingEntries) { entries in
        try require(entries.joined().contains { $0.session_number == 4 && $0.session_platform == "Gold" }, "Missing assigned session")
        try require(entries.joined().contains { $0.name == "Casey Fixture" && $0.start_time == nil }, "Missing unscheduled entry")
    }
    try check("meets:schedule", MeetCalAPI.schedule) { schedules in
        try require(schedules.joined().contains { $0.session_id == 2 && $0.weigh_in_time == "11:00:00" }, "Missing weigh-in")
    }
    try check("meets:athletes", MeetCalAPI.athletes) { rosters in
        try require(rosters.joined().contains { $0.member_id == "100001" && $0.entry_total == 180 }, "Missing entry total")
    }
    try check("meets:athletesSessions", MeetCalAPI.sessionAthletes) { sessions in
        try require(sessions.contains { $0.count == 1 && $0.first?.session_platform == "Red" }, "Missing Red session roster")
    }
    try check("results:search", MeetCalAPI.search) { searches in
        try require(searches.contains { $0.matched_name == "Avery Fixture" && $0.results?.first?.total == 184 }, "Missing exact match")
        try require(searches.contains { $0.suggestions?.contains("Blake Fixture") == true }, "Missing suggestions")
    }
    try check("results:athlete", MeetCalAPI.athlete) { answers in
        try require(answers.contains { $0.isChoice && $0.lifters?.count == 2 && $0.other_results == 1 }, "Missing lifter choices")
        for answer in answers where !answer.isChoice {
            try require(answer.kind == "results" && answer.json != nil, "Missing result history")
        }
        let rows = try answers.flatMap { try $0.rows() }
        try require(rows.contains { $0.name == "Jordan Twin" && $0.total == 150 && $0.body_weight == 63.4 }, "Missing nested lifts")
    }
    try check("reference:qualifyingTotals", MeetCalAPI.qualifyingTotals) { tables in
        try require(tables.joined().contains { $0.event_name == "National Championships" && $0.qualifying_total == 170 }, "Missing qualifying total")
    }
    try check("reference:standards", MeetCalAPI.standards) { tables in
        try require(tables.joined().contains { $0.weight_class == "88+kg" && $0.standard_a == 305 && $0.standard_b == 285 }, "Missing standards")
    }
    try check("reference:records", MeetCalAPI.records) { tables in
        try require(tables.joined().contains { $0.snatch_record == 112 && $0.cj_record == 140 && $0.total_record == 250 }, "Missing records")
    }
    try check("reference:intlRankings", MeetCalAPI.intlRankings) { tables in
        try require(tables.joined().contains { $0.name == "Intl Fixture" && $0.ranking == 1 && $0.percent_a == 104.5 }, "Missing ranking")
    }

    let source = try String(contentsOfFile: "plugins/ios-app-intents/MeetCalAPI.swift", encoding: .utf8)
    let call = #/\bquery\s*\(\s*"([^"]+)"/#.wordBoundaryKind(.simple)
    let queries = Set(source.matches(of: call).map { String($0.1) })
    try require(queries == checked, "Siri query coverage differs: \(queries.symmetricDifference(checked).sorted())")
}

func expectRejection(_ reason: String, _ read: () throws -> Void) throws {
    do { try read() }
    catch is DecodingError { return }
    throw Failure(description: "Siri accepted \(reason)")
}

func checkInvalidAnswers() throws {
    guard let rows = try bodies("meets:upcomingEntry").first as? [Object], var entry = rows.first else {
        throw Failure(description: "Expected an upcoming entry")
    }
    entry["session_number"] = "4"
    try expectRejection("a string session_number") {
        _ = try decode([entry], as: [APIUpcomingEntry].self)
    }
    entry.removeValue(forKey: "session_number")
    let unscheduled = try decode([entry], as: [APIUpcomingEntry].self)
    try require(unscheduled.first?.session_number == nil, "An omitted session must stay unassigned")
    entry.removeValue(forKey: "time_zone")
    try expectRejection("an entry without time_zone") {
        _ = try decode([entry], as: [APIUpcomingEntry].self)
    }

    guard var history = try bodies("results:athlete").compactMap({ $0 as? Object }).first(where: { $0["json"] != nil }) else {
        throw Failure(description: "Expected a lifter history")
    }
    history["json"] = "["
    let answer = try decode(history, as: APIAthleteAnswer.self)
    try expectRejection("malformed nested results") { _ = try answer.rows() }
}

final class SubscriptionServer: URLProtocol, @unchecked Sendable {
    static var token = SiriToken(token: "test", tokenId: UUID().uuidString, expiresAt: .greatestFiniteMagnitude)
    static var replies: [(String, String?, Object)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        do {
            guard let input = request.httpBodyStream else { throw Failure(description: "Missing request body") }
            input.open()
            defer { input.close() }
            let body = try JSONSerialization.jsonObject(with: input) as? Object
            let args = body?["args"] as? Object
            let (path, pass, reply) = Self.replies.removeFirst()
            try require(body?["path"] as? String == path, "Expected \(path)")
            try require(args?["pass"] as? String == pass, "Wrong pass for \(path)")
            let authorization = request.value(forHTTPHeaderField: "Authorization")
            try require(authorization == (pass == nil ? "Bearer \(Self.token.token)" : nil), "Wrong user for \(path)")
            let data = try JSONSerialization.data(withJSONObject: reply)
            client?.urlProtocol(self, didReceive: URLResponse(), cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            fatalError("Unexpected Siri request: \(error)")
        }
    }
}

func checkPremiumReads() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [SubscriptionServer.self]
    let api = MeetCalAPI(config: config, currentToken: { SubscriptionServer.token })
    let denied: Object = ["status": "error", "errorData": ["status": 403]]
    let pending: Object = ["status": "error", "errorData": ["status": 503]]
    let standards = try bodies("reference:standards")[0]
    let answer: Object = ["status": "success", "value": standards]
    SubscriptionServer.replies = [
        ("accessPass:pass", nil, denied),
        ("entitlements:refresh", nil, pending),
        ("accessPass:pass", nil, ["status": "success", "value": ["pass": "old", "rotatesAt": 1]]),
        ("reference:standards", "old", denied),
        ("accessPass:pass", nil, ["status": "success", "value": ["pass": "fresh", "rotatesAt": 2]]),
        ("reference:standards", "fresh", answer),
        ("accessPass:pass", nil, denied),
        ("entitlements:refresh", nil, ["status": "success", "value": ["active": false]]),
    ]
    do {
        _ = try await api.standards()
        throw Failure(description: "Pending verification unlocked a Siri read")
    } catch PassRefusal.unchecked {}
    try require(try await api.standards().first?.standard_a == 210, "First retry after rotation did not recover")
    SubscriptionServer.token = SiriToken(token: "other", tokenId: UUID().uuidString, expiresAt: .greatestFiniteMagnitude)
    do {
        _ = try await api.standards()
        throw Failure(description: "Another account reused the pass or cached answer")
    } catch PassRefusal.notSubscribed {}
    SubscriptionServer.replies = [
        ("accessPass:pass", nil, pending),
        ("accessPass:pass", nil, denied),
        ("entitlements:refresh", nil, ["status": "success", "value": ["active": false]]),
        ("accessPass:pass", nil, ["status": "success", "value": ["pass": "restored", "rotatesAt": 3]]),
    ]
    let savedOffline = { MeetCalAPI.canReadSavedData(offline: true, token: SubscriptionServer.token) }
    try require(!savedOffline(), "A refused account read saved data")
    try require(!MeetCalAPI.canReadSavedData(offline: true, token: nil), "A signed-out reader read saved data")
    let signedOut = MeetCalAPI(config: config, currentToken: { nil })
    let reasons = [await api.lockedReason(), await api.lockedReason(), await api.lockedReason(), await signedOut.lockedReason()]
    try require(reasons == [.unchecked, .notSubscribed, .needsApp, .unconfirmed], "Wrong locked reasons: \(reasons)")
    try require(savedOffline(), "A confirmed account lost its saved data offline")
    SubscriptionServer.replies = [
        ("accessPass:pass", nil, denied),
        ("entitlements:refresh", nil, ["status": "success", "value": ["active": false]]),
    ]
    async let first = api.lockedReason()
    async let second = api.lockedReason()
    let together = [await first, await second]
    try require(together == [.notSubscribed, .notSubscribed], "Two questions asked at once disagreed: \(together)")
    try require(SubscriptionServer.replies.isEmpty, "Missing premium requests")
    print("PASS Siri verification, first retry, rotation and account change")
}

do {
    try checkWatchSync()
    print("PASS Watch snapshots, offline changes and acknowledgements")
    try checkQueries()
    try checkInvalidAnswers()
    try await checkPremiumReads()
    print("PASS missing fields and malformed responses")
    print("Checked \(checked.count) Siri queries and \(answerCount) fixture answers.")
} catch {
    FileHandle.standardError.write(Data("FAIL \(error)\n".utf8))
    exit(1)
}
