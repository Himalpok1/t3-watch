import Foundation

enum WidgetKinds {
    static let status = "T3StatusWidget"
}

struct WatchSummary: Codable, Equatable {
    struct Top: Codable, Equatable {
        let title: String
        let state: String
    }

    let connected: Bool
    let needsYou: Int
    let running: Int
    let failed: Int
    let top: Top?
}

/// What a complication can truthfully show.
enum ComplicationState: Equatable {
    case summary(WatchSummary)
    /// The numbers are too old to trust, so it says so rather than showing a wrong count.
    case stale
    case unpaired
}

/// Reads the summary for the complication, which can't share the app's client.
enum SummaryClient {
    static func fetch() async throws -> WatchSummary? {
        guard let token = Keychain.read() else { return nil }
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "T3HelperBaseURL") as? String,
              let url = URL(string: "/v1/summary", relativeTo: URL(string: raw))
        else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(WatchSummary.self, from: data)
    }

    /// Lets the helper wake the complication. Safe to repeat: the helper keeps the latest.
    static func register(widgetPushToken: Data) async {
        guard let token = Keychain.read(),
              let raw = Bundle.main.object(forInfoDictionaryKey: "T3HelperBaseURL") as? String,
              let url = URL(string: "/v1/widget-push-token", relativeTo: URL(string: raw))
        else { return }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let hex = widgetPushToken.map { String(format: "%02x", $0) }.joined()
        request.httpBody = try? JSONEncoder().encode(["token": hex])
        _ = try? await URLSession.shared.data(for: request)
    }
}
