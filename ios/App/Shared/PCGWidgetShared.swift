import Foundation
import Security

/// Code shared by the PCG Portal app and its sales widget (compiled into both targets).
///
/// The app gets a read-only widget key from the portal right after sign-in
/// (netlify/functions/widget.mjs, POST action "token") and keeps it in the Keychain under the
/// shared App Group, so the widget can fetch today's numbers on its own schedule.
enum PCGShared {
    static let appGroup = "group.com.peoplecapitalgroup.uop"
    static let widgetKind = "PCGSalesWidget"
    static let clockKind = "PCGClockWidget"
    static let approvalsKind = "PCGApprovalsWidget"
    static var endpoint: URL {
        #if DEBUG
        // Debug builds only: point the app + widget at a local test server
        // (App Group defaults key "debugWidgetEndpoint"). Release builds always use the live portal.
        if let s = defaults?.string(forKey: "debugWidgetEndpoint"), let u = URL(string: s) { return u }
        #endif
        return URL(string: "https://uop.peoplecapitalgroup.com/.netlify/functions/widget")!
    }
    static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }
}

// MARK: - Widget key (Keychain, shared through the App Group)

enum WidgetKeyStore {
    private static let service = "com.peoplecapitalgroup.uop.widget-key"
    private static let account = "default"
    /// A signed-out key whose server-side revoke hasn't gone through yet (phone was offline).
    static let pendingRevokeAccount = "pending-revoke"

    private static func query(_ account: String = account) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: PCGShared.appGroup]
    }
    private static var baseQuery: [String: Any] { query() }

    @discardableResult
    static func save(_ key: String, account: String = account) -> Bool {
        let baseQuery = query(account)
        SecItemDelete(baseQuery as CFDictionary)
        var item = baseQuery
        item[kSecValueData as String] = Data(key.utf8)
        // Readable after the phone's first unlock, so the widget can refresh while it's locked.
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    static func load(account: String = account) -> String? {
        var query = query(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func clear(account: String = account) {
        SecItemDelete(query(account) as CFDictionary)
    }
}

// MARK: - What the widget shows (mirrors src/widget-summary.mjs)

struct WidgetSummary: Codable, Equatable {
    struct Scope: Codable, Equatable { let kind: String; let label: String }
    struct VsLastWeek: Codable, Equatable { let pct: Double?; let throughHour: Int? }
    struct WeekToDate: Codable, Equatable { let sales: Double; let pct: Double? }
    struct Store: Codable, Equatable { let pc: String; let name: String; let sales: Double; let laborPct: Double? }

    let scope: Scope
    let busDt: String?
    let asOf: String?
    let storesReporting: Int
    let sales: Double
    let laborPct: Double?
    let laborThresholdPct: Double?
    let vsLastWeek: VsLastWeek?
    let wtd: WeekToDate
    let topStores: [Store]

    var asOfDate: Date? {
        guard let asOf else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: asOf) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: asOf)
    }
}

/// Last good summary, so the widget still shows something when the network is down.
enum SummaryCache {
    private static let key = "widgetSummaryCache"

    struct Entry: Codable { let summary: WidgetSummary; let fetchedAt: Date }

    static func save(_ summary: WidgetSummary) {
        guard let data = try? JSONEncoder().encode(Entry(summary: summary, fetchedAt: Date())) else { return }
        PCGShared.defaults?.set(data, forKey: key)
    }

    static func load() -> Entry? {
        guard let data = PCGShared.defaults?.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Entry.self, from: data)
    }

    static func clear() { PCGShared.defaults?.removeObject(forKey: key) }
}

// MARK: - Time clock (mirrors src/widget-clock.mjs + widget.mjs clockState)

struct ClockStatus: Codable, Equatable {
    struct Punch: Codable, Equatable { let punchType: String; let label: String; let capturedAt: String }
    let linked: Bool
    let state: String?            // "out" | "in" | "meal"
    let since: String?
    let shiftStart: String?
    let workedMinutesToday: Int?
    let workedSecondsToday: Int?
    let nextActions: [String]?
    let punches: [Punch]?
    let periodMinutes: Int?
    let periodEnd: String?

    static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }
    var sinceDate: Date? { Self.date(since) }
    /// For a live "worked today" timer while on the clock: now − minutes already worked.
    /// Exact seconds when the portal sends them, so every timer (widget, lock screen) agrees.
    func workedTimerStart(now: Date = .now) -> Date {
        now.addingTimeInterval(-Double(workedSecondsToday ?? (workedMinutesToday ?? 0) * 60))
    }
}

// MARK: - Approvals (mirrors src/widget-approvals.mjs)

struct ApprovalsSummary: Codable, Equatable {
    struct Kind: Codable, Equatable { let kind: String; let label: String; let count: Int }
    let total: Int
    let overdue: Int
    let overdueHours: Int
    let oldestAt: String?
    let byKind: [Kind]
}

/// Last good copy of any widget's data, by name, so widgets still show something offline.
enum WidgetCache {
    struct Entry<T: Codable>: Codable { let value: T; let fetchedAt: Date }
    static func save<T: Codable>(_ value: T, as name: String) {
        guard let data = try? JSONEncoder().encode(Entry(value: value, fetchedAt: Date())) else { return }
        PCGShared.defaults?.set(data, forKey: "widgetCache.\(name)")
    }
    static func load<T: Codable>(_ type: T.Type, as name: String) -> Entry<T>? {
        guard let data = PCGShared.defaults?.data(forKey: "widgetCache.\(name)") else { return nil }
        return try? JSONDecoder().decode(Entry<T>.self, from: data)
    }
    static func clearAll() {
        for name in ["clock", "approvals"] { PCGShared.defaults?.removeObject(forKey: "widgetCache.\(name)") }
        SummaryCache.clear()
    }
}

// MARK: - Portal calls

private struct KeyRenewal: Decodable { let renewedKey: String? }

enum WidgetAPIError: Error { case signedOut, noWidget, conflict, server(Int), badData }

enum WidgetAPI {
    /// Swap a portal session token (12 h) for a long-lived, read-only widget key.
    static func mintKey(portalToken: String) async throws -> String {
        var req = URLRequest(url: PCGShared.endpoint)
        req.httpMethod = "POST"
        req.setValue("Bearer \(portalToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = #"{"action":"token"}"#.data(using: .utf8)
        let (data, resp) = try await URLSession.shared.data(for: req)
        try check(resp)
        struct Out: Decodable { let token: String }
        guard let out = try? JSONDecoder().decode(Out.self, from: data) else { throw WidgetAPIError.badData }
        return out.token
    }

    /// Fetches the sales summary. When the portal sends back a renewed key (sliding 90 days), it is
    /// saved in place of the old one, so a phone that keeps refreshing never has to sign in again.
    static func fetchSummary(widgetKey: String) async throws -> WidgetSummary {
        try await get(view: "sales", widgetKey: widgetKey)
    }

    static func fetchClock(widgetKey: String) async throws -> ClockStatus {
        try await get(view: "clock", widgetKey: widgetKey)
    }

    static func fetchApprovals(widgetKey: String) async throws -> ApprovalsSummary {
        try await get(view: "approvals", widgetKey: widgetKey)
    }

    /// Sign out: stop this device's widget key on the server too (widget.mjs action 'revoke').
    static func revoke(widgetKey: String) async throws {
        var req = URLRequest(url: PCGShared.endpoint)
        req.httpMethod = "POST"
        req.setValue("Bearer \(widgetKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = #"{"action":"revoke"}"#.data(using: .utf8)
        req.timeoutInterval = 15
        let (_, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        // 401 = already unusable (expired / malformed): nothing left to revoke.
        guard code == 200 || code == 401 else { throw WidgetAPIError.server(code) }
    }

    /// Retries a revoke that couldn't reach the portal at sign-out time.
    static func retryPendingRevoke() async {
        guard let pending = WidgetKeyStore.load(account: WidgetKeyStore.pendingRevokeAccount) else { return }
        if (try? await revoke(widgetKey: pending)) != nil {
            WidgetKeyStore.clear(account: WidgetKeyStore.pendingRevokeAccount)
        }
    }

    /// A time clock punch from the widget's button. Returns the new clock status.
    static func punch(_ punchType: String, widgetKey: String, source: String = "widget") async throws -> ClockStatus {
        var req = URLRequest(url: PCGShared.endpoint)
        req.httpMethod = "POST"
        req.setValue("Bearer \(widgetKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["action": "punch", "punchType": punchType, "source": source])
        req.timeoutInterval = 20
        let (data, resp) = try await URLSession.shared.data(for: req)
        if (resp as? HTTPURLResponse)?.statusCode == 409 { throw WidgetAPIError.conflict }
        try check(resp)
        guard let s = try? JSONDecoder().decode(ClockStatus.self, from: data) else { throw WidgetAPIError.badData }
        return s
    }

    private static func get<T: Decodable>(view: String, widgetKey: String) async throws -> T {
        var comps = URLComponents(url: PCGShared.endpoint, resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "view", value: view)]
        var req = URLRequest(url: comps.url!)
        req.setValue("Bearer \(widgetKey)", forHTTPHeaderField: "Authorization")
        req.timeoutInterval = 20
        let (data, resp) = try await URLSession.shared.data(for: req)
        try check(resp)
        guard let out = try? JSONDecoder().decode(T.self, from: data) else { throw WidgetAPIError.badData }
        if let renewed = (try? JSONDecoder().decode(KeyRenewal.self, from: data))?.renewedKey, !renewed.isEmpty {
            WidgetKeyStore.save(renewed)
        }
        return out
    }

    private static func check(_ resp: URLResponse) throws {
        guard let http = resp as? HTTPURLResponse else { throw WidgetAPIError.badData }
        switch http.statusCode {
        case 200: return
        case 401: throw WidgetAPIError.signedOut
        case 403: throw WidgetAPIError.noWidget
        default: throw WidgetAPIError.server(http.statusCode)
        }
    }
}
