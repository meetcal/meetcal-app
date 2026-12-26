import Foundation
import CryptoKit
import Security

struct APIMeet: Decodable {
    let id: String?
    let name: String
    let start_date: String
    let end_date: String
    let time_zone: String?
    let venue_name: String?
    let venue_city: String?
    let venue_state: String?
    let status: String?

    var locationLine: String {
        [venue_name, [venue_city, venue_state].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " — ")
    }

    var datesLine: String {
        if start_date == end_date { return APIDateFormat.pretty(start_date) }
        return "\(APIDateFormat.pretty(start_date)) – \(APIDateFormat.pretty(end_date))"
    }
}

struct APIScheduleRow: Decodable {
    let date: String
    let meet: String?
    let platform: String
    let session_id: Int
    let start_time: String
    let weigh_in_time: String?
    let weight_class: String
}

struct APIAthlete: Codable, Hashable {
    let member_id: String?
    let name: String
    let age: Int?
    let club: String?
    let gender: String?
    let weight_class: String?
    let entry_total: Int?
    let meet: String?
    let session_number: Int?
    let session_platform: String?
    let wso: String?
}

struct APIUpcomingEntry: Decodable {
    let meet: String
    let time_zone: String
    let name: String
    let member_id: String
    let weight_class: String
    let session_number: Int?
    let session_platform: String?
    let date: String?
    let weigh_in_time: String?
    let start_time: String?
}

struct APILiftingResult: Decodable {
    let meet: String?
    let date: String?
    let name: String?
    let age: String?
    let body_weight: Double?
    let snatch_best: Int?
    let cj_best: Int?
    let total: Int?
}

struct APILifterChoice: Decodable {
    let id: String
    let name: String
    let label: String
    let results: Double
    let latest_date: String
}

struct APILifterCard: Decodable {
    let id: String
    let name: String
    let label: String
}

struct APIAthleteAnswer: Decodable {
    let kind: String
    let lifter: APILifterCard?
    let json: String?
    let year_bests: APIYearBests?
    let lifters: [APILifterChoice]?
    let other_results: Double?

    var isChoice: Bool { kind == "choose" }

    func rows() throws -> [APILiftingResult] {
        guard let json else { return [] }
        return try JSONDecoder().decode([APILiftingResult].self, from: Data(json.utf8))
    }
}

struct APISearchResponse: Decodable {
    let matched_name: String?
    let suggestions: [String]?
    let results: [APILiftingResult]?
}

struct APIYearBests: Decodable {
    let best_snatch: Double?
    let best_cj: Double?
    let best_total: Double?

    var hasAnyBest: Bool {
        [best_snatch, best_cj, best_total].contains { ($0 ?? 0) > 0 }
    }
}

struct APIQualifyingTotalRow: Decodable {
    let event_name: String?
    let gender: String?
    let age_category: String?
    let weight_class: String?
    let qualifying_total: Double?
}

struct APIStandardRow: Decodable {
    let age_category: String?
    let gender: String?
    let standard_a: Double?
    let standard_b: Double?
    let weight_class: String?
}

struct APIRecordRow: Decodable {
    let age_category: String?
    let gender: String?
    let weight_class: String?
    let record_type: String?
    let snatch_record: Double?
    let cj_record: Double?
    let total_record: Double?
}

struct APIIntlRankingRow: Decodable {
    let meet: String?
    let ranking: Int?
    let name: String?
    let weight_class: String?
    let total: Double?
    let percent_a: Double?
    let gender: String?
    let age_category: String?
}

enum APIDateFormat {
    static func pretty(_ iso: String) -> String {
        let input = DateFormatter()
        input.dateFormat = "yyyy-MM-dd"
        input.locale = Locale(identifier: "en_US_POSIX")
        let datePart = String(iso.prefix(10))
        guard let date = input.date(from: datePart) else { return iso }
        let output = DateFormatter()
        output.dateStyle = .medium
        output.timeStyle = .none
        return output.string(from: date)
    }
}

enum APIDayFormat {
    private static let utc = TimeZone(identifier: "UTC") ?? TimeZone(secondsFromGMT: 0) ?? .current

    static func short(_ iso: String?) -> String? {
        guard let iso, iso.count >= 10 else { return nil }
        let input = DateFormatter()
        input.locale = Locale(identifier: "en_US_POSIX")
        input.timeZone = utc
        input.dateFormat = "yyyy-MM-dd"
        input.isLenient = false
        guard let date = input.date(from: String(iso.prefix(10))) else { return nil }
        let output = DateFormatter()
        output.timeZone = utc
        output.setLocalizedDateFormatFromTemplate("EEEMMMd")
        return output.string(from: date)
    }
}

enum APITimeFormat {
    static func display(_ raw: String) -> String {
        let input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let (hour, minute) = parse(input) else { return input }
        let period = hour >= 12 ? "PM" : "AM"
        let displayHour = hour % 12 == 0 ? 12 : hour % 12
        return "\(displayHour):\(minute < 10 ? "0" : "")\(minute) \(period)"
    }

    static func parse(_ input: String) -> (hour: Int, minute: Int)? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        var period: String?
        for candidate in ["AM", "PM"] where text.hasSuffix(candidate) {
            period = candidate
            text = String(text.dropLast(2)).trimmingCharacters(in: .whitespaces)
        }
        let parts = text.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2 || parts.count == 3,
              parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy { $0.isASCII && $0.isNumber } }),
              parts[0].count <= 2,
              parts.dropFirst().allSatisfy({ $0.count == 2 }),
              let hour = Int(parts[0]),
              let minute = Int(parts[1]),
              minute <= 59,
              (parts.count == 2 ? 0 : Int(parts[2]) ?? 60) <= 59
        else { return nil }
        if let period {
            guard (1...12).contains(hour) else { return nil }
            return (hour % 12 + (period == "PM" ? 12 : 0), minute)
        }
        guard hour <= 23 else { return nil }
        return (hour, minute)
    }
}

enum MeetLocalTime {
    static func instant(date: String?, time: String?, timeZone: String?) -> Date? {
        guard let date, let time, let timeZone,
              let zone = TimeZone(identifier: timeZone),
              let (hour, minute) = APITimeFormat.parse(time)
        else { return nil }
        let dayParts = date.prefix(10).split(separator: "-", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard dayParts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let components = DateComponents(year: dayParts[0], month: dayParts[1], day: dayParts[2], hour: hour, minute: minute)
        guard let instant = calendar.date(from: components),
              calendar.dateComponents([.year, .month, .day], from: instant)
                == DateComponents(year: dayParts[0], month: dayParts[1], day: dayParts[2])
        else { return nil }
        return instant
    }

    static func day(of instant: Date, timeZone: String?) -> String? {
        guard let timeZone, let zone = TimeZone(identifier: timeZone) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: instant)
    }

    static func spoken(_ instant: Date, timeZone: String) -> String {
        let zone = TimeZone(identifier: timeZone) ?? .current
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = "h:mm a"
        let clock = formatter.string(from: instant)
        guard let abbreviation = zone.abbreviation(for: instant) else { return clock }
        return "\(clock) \(abbreviation)"
    }
}

struct APIAccessPass: Decodable {
    let pass: String
    let rotatesAt: Double
}

struct APIEntitlement: Decodable {
    let active: Bool
}

struct SiriToken: Decodable {
    let token: String
    let tokenId: String
    let expiresAt: Double

    static let service = "meetcal.siri:no-auth"
    static let account = "siri_api_token"

    static func stored(now: Date = Date()) -> SiriToken? {
        var query = itemQuery
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let stored = try? JSONDecoder().decode(SiriToken.self, from: data),
              !stored.token.isEmpty,
              stored.expiresAt / 1000 > now.timeIntervalSince1970
        else { return nil }
        return stored
    }

    static func discard(tokenId: String) {
        guard stored()?.tokenId == tokenId else { return }
        _ = SecItemDelete(itemQuery as CFDictionary)
    }

    private static var itemQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: Data(account.utf8),
        ]
    }
}

enum HistoryCutoff {
    static let yearBestsYears = 1

    static func date(yearsAgo years: Int, now: Date = Date()) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? TimeZone(secondsFromGMT: 0) ?? .current
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        return format(
            year: (today.year ?? 1970) - years,
            month: today.month ?? 1,
            day: today.day ?? 1
        )
    }

    static func format(year: Int, month: Int, day: Int) -> String {
        var month = month
        var day = day
        let isLeapYear = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
        if month == 2, day == 29, !isLeapYear {
            month = 3
            day = 1
        }
        return "\(zeroPadded(year, width: 4))-\(zeroPadded(month, width: 2))-\(zeroPadded(day, width: 2))"
    }

    private static func zeroPadded(_ value: Int, width: Int) -> String {
        let digits = String(value)
        return String(repeating: "0", count: max(0, width - digits.count)) + digits
    }
}

enum PassRefusal: Error {
    case notSubscribed
    case unconfirmed
    case needsApp
    case unchecked
    case unreachable
}

enum MeetCalAPIError: Error {
    case badStatus(Int)
    case queryFailed
    case functionFailed(status: Int?)
}

actor MeetCalAPI {
    static let shared = MeetCalAPI()

    private let convexURL: URL = {
        let configured = (Bundle.main.infoDictionary?["MeetCalConvexURL"] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return URL(string: configured.isEmpty ? "https://disciplined-hare-790.convex.cloud" : configured)
            ?? URL(string: "https://disciplined-hare-790.convex.cloud")!
    }()
    private let session: URLSession
    private let ttl: TimeInterval = 300

    private var memoryCache: [String: (Date, Data)] = [:]

    static let premiumFunctions: Set<String> = [
        "reference:records",
        "reference:standards",
        "reference:qualifyingTotals",
        "reference:intlRankings",
        "reference:nationalRankings",
        "reference:nationalRankingsByYear",
        "reference:wsoList",
        "reference:registrationWsos",
        "reference:wsoAgeGroups",
        "reference:wsoRecords",
        "reference:adaptiveRecords",
        "reference:clubs",
        "reference:clubAthletes",
        "reference:clubMeets",
        "reference:wsoAthletes",
        "reference:clubMeetStats",
        "reference:wsoMeetStats",
        "results:byMeet",
        "results:byNames",
        "results:recent",
        "results:yearBests",
        "results:bests",
        "results:athlete",
        "results:search",
        "meets:packageForMeet",
    ]

    private struct HeldPass: Codable {
        let pass: String
        let until: TimeInterval
        let tokenId: String
    }

    private static let passMinHold: TimeInterval = 300
    private static let heldPassKey = "meetcalAccessPass"
    private static let refusedTokenKey = "meetcalRefusedSiriToken"

    static func canReadSavedData(offline: Bool = false, token: SiriToken? = SiriToken.stored()) -> Bool {
        guard let token else { return false }
        if offline { return UserDefaults.standard.string(forKey: refusedTokenKey) != token.tokenId }
        guard let held = persistedPass(), held.tokenId == token.tokenId else { return false }
        return Date().timeIntervalSince1970 < held.until
    }

    private var heldPass: HeldPass?
    private var loadedHeldPass = false
    private var passFetches: [String: Task<Result<HeldPass, PassRefusal>, Never>] = [:]
    private let currentToken: @Sendable () -> SiriToken?

    private let cacheDirectory: URL?

    init(config: URLSessionConfiguration = .default, currentToken: @escaping @Sendable () -> SiriToken? = { SiriToken.stored() }) {
        self.currentToken = currentToken
        config.timeoutIntervalForRequest = 12
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)
        self.cacheDirectory = Self.makeCacheDirectory()
    }

    static let upcomingEntryDays = 14

    private static func wholeHourNow() -> Double {
        let hourMs = 3_600_000.0
        return (Date().timeIntervalSince1970 * 1000 / hourMs).rounded(.down) * hourMs
    }

    func meets() async throws -> [APIMeet] {
        try await query("meets:list", args: ["now": Self.wholeHourNow()])
    }

    func meetDetails(meet: String) async throws -> APIMeet {
        try await query("meets:details", args: ["meet": meet])
    }

    func upcomingEntries(name: String) async throws -> [APIUpcomingEntry] {
        try await query(
            "meets:upcomingEntry",
            args: ["name": name, "now": Self.wholeHourNow(), "days": Self.upcomingEntryDays]
        )
    }

    func schedule(meet: String) async throws -> [APIScheduleRow] {
        try await query("meets:schedule", args: ["meet": meet])
    }

    func athletes(meet: String) async throws -> [APIAthlete] {
        try await query("meets:athletes", args: ["meet": meet])
    }

    func sessionAthletes(meet: String, sessionNumber: Int, platform: String) async throws -> [APIAthlete] {
        try await query(
            "meets:athletesSessions",
            args: ["meet": meet, "sessionNumber": sessionNumber, "platform": platform]
        )
    }

    func search(_ query: String) async throws -> APISearchResponse {
        try await self.query("results:search", args: ["query": query])
    }

    func athlete(name: String, lifter: String?, other: Bool) async throws -> APIAthleteAnswer {
        var args: [String: Any] = ["name": name, "cutoffDate": HistoryCutoff.date(yearsAgo: HistoryCutoff.yearBestsYears)]
        if let lifter { args["lifter"] = lifter }
        if other { args["other"] = true }
        return try await query("results:athlete", args: args)
    }

    func qualifyingTotals() async throws -> [APIQualifyingTotalRow] {
        try await query("reference:qualifyingTotals")
    }

    func standards() async throws -> [APIStandardRow] {
        try await query("reference:standards")
    }

    func records() async throws -> [APIRecordRow] {
        try await query("reference:records")
    }

    func intlRankings() async throws -> [APIIntlRankingRow] {
        try await query("reference:intlRankings")
    }

    private func query<T: Decodable>(_ path: String, args: [String: Any] = [:]) async throws -> T {
        let bodyData = try Self.requestBody(path, args: args)
        let token: SiriToken?
        if Self.isPremiumCall(path, args: args) {
            guard let stored = currentToken() else {
                forgetPass()
                throw PassRefusal.needsApp
            }
            token = stored
        } else {
            token = nil
        }
        let scope = token.map { "premium \($0.tokenId)" } ?? "convex"
        let cacheKey = "\(scope) \(String(decoding: bodyData, as: UTF8.self))"
        let data: Data
        if let cached = cachedData(for: cacheKey) {
            data = cached
        } else {
            if let token {
                data = try await fetch(path, args: args, token: token)
                guard currentToken()?.tokenId == token.tokenId else { throw PassRefusal.needsApp }
            } else {
                data = try await post(bodyData)
            }
            storeData(data, for: cacheKey)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private static func requestBody(_ path: String, args: [String: Any]) throws -> Data {
        let body: [String: Any] = ["path": path, "args": args, "format": "json"]
        return try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
    }

    static func isPremiumCall(_ path: String, args: [String: Any]) -> Bool {
        guard premiumFunctions.contains(path) else { return false }
        return path != "results:search" || (args["startDate"] != nil && args["endDate"] != nil)
    }

    private static func adding(pass: String, to args: [String: Any]) -> [String: Any] {
        var withPass = args
        withPass["pass"] = pass
        return withPass
    }

    private func fetch(_ path: String, args: [String: Any], token: SiriToken) async throws -> Data {
        let pass = try await accessPass(for: token).get()
        do {
            return try await post(Self.requestBody(path, args: Self.adding(pass: pass, to: args)))
        } catch MeetCalAPIError.functionFailed(let status) where status == 401 || status == 403 {
            let fresh = try await accessPass(for: token, refused: pass).get()
            guard fresh != pass else {
                throw MeetCalAPIError.functionFailed(status: status)
            }
            return try await post(Self.requestBody(path, args: Self.adding(pass: fresh, to: args)))
        }
    }

    private func accessPass(for token: SiriToken, refused: String? = nil) async -> Result<String, PassRefusal> {
        guard currentToken()?.tokenId == token.tokenId else { return .failure(.needsApp) }
        if !loadedHeldPass {
            loadedHeldPass = true
            heldPass = Self.persistedPass()
        }
        if let held = heldPass, held.tokenId != token.tokenId || held.pass == refused {
            forgetPass()
        }
        if let held = heldPass, refused != nil || Date().timeIntervalSince1970 < held.until {
            return .success(held.pass)
        }
        let result = await sharedPassFetch(with: token)
        guard currentToken()?.tokenId == token.tokenId else { return .failure(.needsApp) }
        if case .failure(let refusal) = result, refusal == .unreachable || refusal == .unchecked, let held = heldPass, held.tokenId == token.tokenId {
            return .success(held.pass)
        }
        return result.map(\.pass)
    }

    private func sharedPassFetch(with token: SiriToken) async -> Result<HeldPass, PassRefusal> {
        let pending = passFetches[token.tokenId] ?? Task { await self.fetchPass(with: token) }
        passFetches[token.tokenId] = pending
        return await pending.value
    }

    private func fetchPass(with token: SiriToken) async -> Result<HeldPass, PassRefusal> {
        let fetched = await requestPass(with: token)
        passFetches[token.tokenId] = nil
        guard currentToken()?.tokenId == token.tokenId else { return .failure(.needsApp) }
        switch fetched {
        case .success(let pass):
            heldPass = pass
            Self.persist(pass)
            UserDefaults.standard.removeObject(forKey: Self.refusedTokenKey)
        case .failure(.unreachable), .failure(.unchecked): break
        case .failure(.notSubscribed):
            forgetPass()
            UserDefaults.standard.set(token.tokenId, forKey: Self.refusedTokenKey)
        case .failure: forgetPass()
        }
        return fetched
    }

    func lockedReason() async -> PassRefusal {
        guard let token = currentToken() else { return .unconfirmed }
        switch await sharedPassFetch(with: token) {
        case .success: return .needsApp
        case .failure(let refusal): return refusal
        }
    }

    private func requestPass(with token: SiriToken) async -> Result<HeldPass, PassRefusal> {
        do {
            return .success(try await passAnswer(with: token))
        } catch where Self.refusal(from: error) == .needsApp {
            SiriToken.discard(tokenId: token.tokenId)
            return .failure(.needsApp)
        } catch where Self.refusal(from: error) == .notSubscribed {
            do {
                guard try await refreshedEntitlement(with: token).active else { return .failure(.notSubscribed) }
                return .success(try await passAnswer(with: token))
            } catch {
                return .failure(Self.refusal(from: error))
            }
        } catch {
            return .failure(Self.refusal(from: error))
        }
    }

    private static func refusal(from error: Error) -> PassRefusal {
        switch error {
        case MeetCalAPIError.functionFailed(status: 401), MeetCalAPIError.badStatus(401): return .needsApp
        case MeetCalAPIError.functionFailed(status: 403): return .notSubscribed
        case MeetCalAPIError.functionFailed: return .unchecked
        default: return .unreachable
        }
    }

    private func refreshedEntitlement(with token: SiriToken) async throws -> APIEntitlement {
        let refreshed = try await post(
            Self.requestBody("entitlements:refresh", args: [:]),
            endpoint: "api/action",
            token: token.token
        )
        return try JSONDecoder().decode(APIEntitlement.self, from: refreshed)
    }

    private func passAnswer(with token: SiriToken) async throws -> HeldPass {
        let data = try await post(Self.requestBody("accessPass:pass", args: [:]), token: token.token)
        let answer = try JSONDecoder().decode(APIAccessPass.self, from: data)
        guard !answer.pass.isEmpty else { throw MeetCalAPIError.queryFailed }
        let until = max(answer.rotatesAt / 1000, Date().timeIntervalSince1970 + Self.passMinHold)
        return HeldPass(pass: answer.pass, until: until, tokenId: token.tokenId)
    }

    private func forgetPass() {
        if heldPass != nil || !loadedHeldPass { Self.persist(nil) }
        heldPass = nil
        loadedHeldPass = true
    }

    private static func persistedPass() -> HeldPass? {
        guard let data = UserDefaults.standard.data(forKey: heldPassKey) else { return nil }
        return try? JSONDecoder().decode(HeldPass.self, from: data)
    }

    private static func persist(_ held: HeldPass?) {
        if let held, let data = try? JSONEncoder().encode(held) {
            UserDefaults.standard.set(data, forKey: heldPassKey)
        } else {
            UserDefaults.standard.removeObject(forKey: heldPassKey)
        }
    }

    private func post(_ bodyData: Data, endpoint: String = "api/query", token: String? = nil) async throws -> Data {
        var request = URLRequest(url: convexURL.appendingPathComponent(endpoint))
        request.httpMethod = "POST"
        request.httpBody = bodyData
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, response) = try await session.data(for: request)
        let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if let envelope, envelope["status"] as? String == "error" {
            let errorData = envelope["errorData"] as? [String: Any]
            throw MeetCalAPIError.functionFailed(status: (errorData?["status"] as? NSNumber)?.intValue)
        }
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw MeetCalAPIError.badStatus(http.statusCode)
        }
        guard let envelope, envelope["status"] as? String == "success" else {
            throw MeetCalAPIError.queryFailed
        }
        let value = envelope["value"] ?? NSNull()
        if let object = value as? [String: Any], let text = object["json"] as? String, Set(object.keys).isSubset(of: ["json", "etag"]) {
            return Data(text.utf8)
        }
        return try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
    }

    private static func makeCacheDirectory() -> URL? {
        let fileManager = FileManager.default
        let base = fileManager
            .containerURL(forSecurityApplicationGroupIdentifier: MeetCalShared.appGroupIdentifier)?
            .appendingPathComponent("Library/Caches", isDirectory: true)
            ?? fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first
        guard let directory = base?.appendingPathComponent("MeetCalAPI", isDirectory: true) else {
            return nil
        }
        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            return directory
        } catch {
            return nil
        }
    }

    private func cacheFileURL(for key: String) -> URL? {
        guard let cacheDirectory else { return nil }
        let digest = SHA256.hash(data: Data(key.utf8))
        let name = digest.map { String(format: "%02x", $0) }.joined()
        return cacheDirectory.appendingPathComponent(name, isDirectory: false)
    }

    private func cachedData(for key: String) -> Data? {
        if let (ts, data) = memoryCache[key], Date().timeIntervalSince(ts) < ttl {
            return data
        }
        guard let url = cacheFileURL(for: key),
              let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let modified = attributes[.modificationDate] as? Date,
              Date().timeIntervalSince(modified) < ttl,
              let data = try? Data(contentsOf: url) else {
            return nil
        }
        memoryCache[key] = (modified, data)
        return data
    }

    private func storeData(_ data: Data, for key: String) {
        let now = Date()
        memoryCache[key] = (now, data)
        migrateLegacyDefaultsCacheOnce()
        pruneExpiredOnce(now: now)
        guard let url = cacheFileURL(for: key) else { return }
        try? data.write(to: url, options: [.atomic])
    }

    private var pruned = false

    private func pruneExpiredOnce(now: Date) {
        guard !pruned, let cacheDirectory else { return }
        pruned = true
        let fileManager = FileManager.default
        guard let files = try? fileManager.contentsOfDirectory(
            at: cacheDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey]
        ) else { return }
        for file in files {
            let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?
                .contentModificationDate ?? .distantPast
            if now.timeIntervalSince(modified) >= ttl {
                try? fileManager.removeItem(at: file)
            }
        }
    }

    private static let legacyCacheMigratedKey = "apiCacheMovedToFiles"
    private var checkedLegacyCache = false

    private func migrateLegacyDefaultsCacheOnce() {
        guard !checkedLegacyCache else { return }
        checkedLegacyCache = true
        let defaults = SharedStore.defaults
        guard !defaults.bool(forKey: Self.legacyCacheMigratedKey) else { return }
        for key in defaults.dictionaryRepresentation().keys
        where key.hasPrefix("apiCacheData::") || key.hasPrefix("apiCacheTS::") {
            defaults.removeObject(forKey: key)
        }
        defaults.set(true, forKey: Self.legacyCacheMigratedKey)
    }
}
