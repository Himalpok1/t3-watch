import Foundation

enum HelperError: LocalizedError {
    case unauthorized
    case server(status: Int, code: String, message: String)
    case misconfigured

    var isThreadGone: Bool {
        if case let .server(_, code, _) = self { return code == "thread_gone" }
        return false
    }

    var errorDescription: String? {
        switch self {
        case .unauthorized: return "This watch is no longer paired."
        case let .server(_, _, message): return message
        case .misconfigured: return "Helper address is not set in this build."
        }
    }

    var isNotPending: Bool {
        if case let .server(_, code, _) = self { return code == "not_pending" }
        return false
    }
}

/// Plain HTTPS only. watchOS blocks WebSockets for apps like this (TN3135), which is why the helper exists.
struct HelperAPI {
    private struct ErrorBody: Decodable {
        let error: String
        let message: String?
    }

    private struct PairResponse: Decodable {
        let token: String
    }

    static func baseURL() -> URL? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "T3HelperBaseURL") as? String else { return nil }
        return URL(string: raw)
    }

    private func send(_ method: String, _ path: String, body: (any Encodable)? = nil, token: String?) async throws -> Data {
        guard let base = Self.baseURL(), let url = URL(string: path, relativeTo: base) else {
            throw HelperError.misconfigured
        }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200 ..< 300).contains(status) else {
            let parsed = try? JSONDecoder().decode(ErrorBody.self, from: data)
            if status == 401, parsed?.error != "invalid_code" { throw HelperError.unauthorized }
            throw HelperError.server(
                status: status,
                code: parsed?.error ?? "http_\(status)",
                message: parsed?.message ?? "Helper returned an error (\(status))."
            )
        }
        return data
    }

    func pair(code: String, label: String) async throws -> String {
        let data = try await send("POST", "/v1/pair", body: ["code": code, "label": label], token: nil)
        return try JSONDecoder().decode(PairResponse.self, from: data).token
    }

    func status(token: String) async throws -> StatusResponse {
        try JSONDecoder().decode(StatusResponse.self, from: await send("GET", "/v1/status", token: token))
    }

    func registerPush(token: String, pushToken: String) async throws {
        _ = try await send("POST", "/v1/push-token", body: ["token": pushToken], token: token)
    }

    private func pathComponent(_ value: String) -> String {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    private func requestPath(_ route: RequestRoute) -> String {
        let collection = route.kind == .question ? "questions" : "requests"
        return "/v1/threads/\(pathComponent(route.threadId))/\(collection)/\(pathComponent(route.requestId))"
    }

    func detail(route: RequestRoute, token: String) async throws -> ApprovalDetail {
        try JSONDecoder().decode(ApprovalDetail.self, from: await send("GET", requestPath(route), token: token))
    }

    func respond(route: RequestRoute, decision: Decision, token: String) async throws {
        _ = try await send("POST", requestPath(route) + "/respond", body: ["decision": decision.rawValue], token: token)
    }

    func thread(id: String, token: String) async throws -> ThreadDetail {
        try JSONDecoder().decode(ThreadDetail.self, from: await send("GET", "/v1/threads/\(pathComponent(id))", token: token))
    }

    func sendMessage(threadId: String, key: String, text: String, token: String) async throws {
        _ = try await send("POST", "/v1/threads/\(pathComponent(threadId))/messages", body: ["key": key, "text": text], token: token)
    }

    func threadModels(threadId: String, token: String) async throws -> ThreadModels {
        try JSONDecoder().decode(ThreadModels.self, from: await send("GET", "/v1/threads/\(pathComponent(threadId))/models", token: token))
    }

    func setModel(threadId: String, choice: ModelChoice, token: String) async throws {
        _ = try await send("POST", "/v1/threads/\(pathComponent(threadId))/model", body: choice, token: token)
    }

    func threadAccess(threadId: String, token: String) async throws -> ThreadAccess {
        try JSONDecoder().decode(ThreadAccess.self, from: await send("GET", "/v1/threads/\(pathComponent(threadId))/access", token: token))
    }

    func setThreadAccess(threadId: String, mode: String, token: String) async throws {
        _ = try await send("POST", "/v1/threads/\(pathComponent(threadId))/access", body: ["mode": mode], token: token)
    }

    func usage(token: String) async throws -> UsageReport {
        try JSONDecoder().decode(UsageReport.self, from: await send("GET", "/v1/usage", token: token))
    }

    private func query(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=+?"))) ?? value
    }

    func newThreadOptions(deviceId: String, token: String) async throws -> NewThreadOptions {
        try JSONDecoder().decode(NewThreadOptions.self, from: await send("GET", "/v1/new-thread/options?device=\(query(deviceId))", token: token))
    }

    func projects(token: String) async throws -> ProjectGroups {
        try JSONDecoder().decode(ProjectGroups.self, from: await send("GET", "/v1/projects", token: token))
    }

    func projectThreads(projectId: String, token: String) async throws -> ProjectThreads {
        try JSONDecoder().decode(ProjectThreads.self, from: await send("GET", "/v1/projects/\(pathComponent(projectId))/threads", token: token))
    }

    func folders(deviceId: String, path: String?, token: String) async throws -> FolderListing {
        var route = "/v1/folders?device=\(query(deviceId))"
        if let path { route += "&path=\(query(path))" }
        return try JSONDecoder().decode(FolderListing.self, from: await send("GET", route, token: token))
    }

    func lookupRepository(deviceId: String, repository: String, token: String) async throws -> RepositoryLookup {
        let body = ["deviceId": deviceId, "repository": repository]
        return try JSONDecoder().decode(RepositoryLookup.self, from: await send("POST", "/v1/repositories/lookup", body: body, token: token))
    }

    /// `fields` is one of the three ways to add a project, as the helper's route expects them.
    func createProject(fields: [String: String], token: String) async throws -> ProjectCreated {
        try JSONDecoder().decode(ProjectCreated.self, from: await send("POST", "/v1/projects", body: fields, token: token))
    }

    private struct NewThreadBody: Encodable {
        let deviceId: String
        let key: String
        let projectId: String
        let text: String
        let runtimeMode: String
        let model: ModelChoice
    }

    func startThread(deviceId: String, key: String, projectId: String, text: String, runtimeMode: String, model: ModelChoice, token: String) async throws {
        let body = NewThreadBody(deviceId: deviceId, key: key, projectId: projectId, text: text, runtimeMode: runtimeMode, model: model)
        _ = try await send("POST", "/v1/threads", body: body, token: token)
    }

    func question(route: RequestRoute, token: String) async throws -> QuestionDetail {
        try JSONDecoder().decode(QuestionDetail.self, from: await send("GET", requestPath(route), token: token))
    }

    /// Sends option positions, never text: the helper looks up the real answer values.
    func answer(route: RequestRoute, selections: [String: Int], token: String) async throws {
        _ = try await send("POST", requestPath(route) + "/answer", body: ["selections": selections], token: token)
    }

    func stop(threadId: String, token: String) async throws {
        _ = try await send("POST", "/v1/threads/\(pathComponent(threadId))/stop", token: token)
    }
}
