import Foundation
import WatchKit
import WidgetKit

@MainActor
final class AppModel: ObservableObject {
    static let shared = AppModel()

    enum Connection: Equatable {
        case loading
        case online
        case t3Offline
        case helperUnreachable(String)
    }

    @Published private(set) var isPaired: Bool
    @Published private(set) var threads: [WatchThread] = []
    @Published private(set) var connection: Connection = .loading
    @Published private(set) var pushEnabled = false
    @Published private(set) var devices: [DeviceInfo] = []
    @Published var activeSheet: ActiveSheet?

    private let api = HelperAPI()
    private var pushToken: String?
    private var waitingOnFace: Int?

    private var token: String? { Keychain.read() }

    private init() {
        #if DEBUG
        if CommandLine.arguments.contains("--ui-test-reset") { Keychain.delete() }
        #endif
        Keychain.moveToSharedGroupIfNeeded()
        isPaired = Keychain.read() != nil
    }

    func pair(code: String) async throws {
        let label = WKInterfaceDevice.current().name
        let newToken = try await api.pair(code: code, label: label)
        guard Keychain.write(newToken) else {
            throw NSError(domain: "T3Watch", code: 1, userInfo: [NSLocalizedDescriptionKey: "Couldn't save the pairing."])
        }
        isPaired = true
        await sendPushTokenIfPossible()
        await syncComplication()
        await refresh()
    }

    func unpair() {
        Keychain.delete()
        isPaired = false
        threads = []
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetKinds.status)
        connection = .loading
    }

    func pollWhileActive() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(5))
        }
    }

    func refresh() async {
        guard let token else { return }
        do {
            let status = try await api.status(token: token)
            // The app is the freshest source there is, so don't leave the watch face behind it.
            let waiting = status.threads.filter { $0.state == .approval || $0.state == .question }.count
            if waiting != waitingOnFace {
                waitingOnFace = waiting
                WidgetCenter.shared.reloadTimelines(ofKind: WidgetKinds.status)
            }
            threads = status.threads
            pushEnabled = status.pushEnabled
            devices = status.devices
            connection = status.connected ? .online : .t3Offline
        } catch HelperError.unauthorized {
            unpair()
        } catch is CancellationError {
            return
        } catch {
            if (error as? URLError)?.code == .cancelled { return }
            connection = .helperUnreachable(error.localizedDescription)
        }
    }

    /// The complication registers itself, but it can get its token before the watch is paired.
    func syncComplication() async {
        if let pushInfo = await WidgetCenter.shared.currentPushInfo {
            await SummaryClient.register(widgetPushToken: pushInfo.token)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetKinds.status)
    }

    func setPushToken(_ value: String) async {
        pushToken = value
        await sendPushTokenIfPossible()
    }

    private func sendPushTokenIfPossible() async {
        guard let token, let pushToken else { return }
        try? await api.registerPush(token: token, pushToken: pushToken)
    }

    func detail(for route: RequestRoute) async throws -> ApprovalDetail {
        guard let token else { throw HelperError.unauthorized }
        return try await api.detail(route: route, token: token)
    }

    func respond(route: RequestRoute, decision: Decision) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.respond(route: route, decision: decision, token: token)
        await refresh()
    }

    func thread(id: String) async throws -> ThreadDetail {
        guard let token else { throw HelperError.unauthorized }
        return try await api.thread(id: id, token: token)
    }

    func sendMessage(threadId: String, key: String, text: String) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.sendMessage(threadId: threadId, key: key, text: text, token: token)
        await refresh()
    }

    func threadModels(threadId: String) async throws -> ThreadModels {
        guard let token else { throw HelperError.unauthorized }
        return try await api.threadModels(threadId: threadId, token: token)
    }

    func setModel(threadId: String, choice: ModelChoice) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.setModel(threadId: threadId, choice: choice, token: token)
    }

    func threadAccess(threadId: String) async throws -> ThreadAccess {
        guard let token else { throw HelperError.unauthorized }
        return try await api.threadAccess(threadId: threadId, token: token)
    }

    func setThreadAccess(threadId: String, mode: String) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.setThreadAccess(threadId: threadId, mode: mode, token: token)
    }

    func usage() async throws -> UsageReport {
        guard let token else { throw HelperError.unauthorized }
        return try await api.usage(token: token)
    }

    func newThreadOptions(deviceId: String) async throws -> NewThreadOptions {
        guard let token else { throw HelperError.unauthorized }
        return try await api.newThreadOptions(deviceId: deviceId, token: token)
    }

    func startThread(deviceId: String, key: String, projectId: String, text: String, runtimeMode: String, model: ModelChoice) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.startThread(deviceId: deviceId, key: key, projectId: projectId, text: text, runtimeMode: runtimeMode, model: model, token: token)
        await refresh()
    }

    func projects() async throws -> ProjectGroups {
        guard let token else { throw HelperError.unauthorized }
        return try await api.projects(token: token)
    }

    func projectThreads(projectId: String) async throws -> ProjectThreads {
        guard let token else { throw HelperError.unauthorized }
        return try await api.projectThreads(projectId: projectId, token: token)
    }

    func folders(deviceId: String, path: String?) async throws -> FolderListing {
        guard let token else { throw HelperError.unauthorized }
        return try await api.folders(deviceId: deviceId, path: path, token: token)
    }

    func lookupRepository(deviceId: String, repository: String) async throws -> RepositoryLookup {
        guard let token else { throw HelperError.unauthorized }
        return try await api.lookupRepository(deviceId: deviceId, repository: repository, token: token)
    }

    func createProject(fields: [String: String]) async throws -> ProjectCreated {
        guard let token else { throw HelperError.unauthorized }
        return try await api.createProject(fields: fields, token: token)
    }

    func question(for route: RequestRoute) async throws -> QuestionDetail {
        guard let token else { throw HelperError.unauthorized }
        return try await api.question(route: route, token: token)
    }

    func answer(route: RequestRoute, selections: [String: Int]) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.answer(route: route, selections: selections, token: token)
        await refresh()
    }

    func stop(threadId: String) async throws {
        guard let token else { throw HelperError.unauthorized }
        try await api.stop(threadId: threadId, token: token)
        await refresh()
    }
}
