import Foundation

struct StatusResponse: Decodable {
    let connected: Bool
    let pushEnabled: Bool
    let threads: [WatchThread]
    let devices: [DeviceInfo]
}

/// One T3 server the helper can reach.
struct DeviceInfo: Decodable, Equatable, Identifiable, Hashable {
    let id: String
    let label: String
    let connected: Bool
}

struct ProjectGroup: Decodable, Equatable, Identifiable {
    let device: DeviceInfo
    let projects: [ProjectRow]
    var id: String { device.id }
}

struct ProjectGroups: Decodable, Equatable {
    let groups: [ProjectGroup]
}

struct ProjectRow: Decodable, Equatable, Identifiable, Hashable {
    struct Clone: Decodable, Equatable, Hashable {
        let phase: String
        let percent: Int?
        let error: String?
    }

    let id: String
    let title: String
    let threadCount: Int
    let needsYou: Int
    let running: Int
    let clone: Clone?
}

struct ProjectThreads: Decodable, Equatable {
    let deviceId: String
    let threads: [WatchThread]
}

struct FolderListing: Decodable, Equatable {
    struct Folder: Decodable, Equatable, Identifiable {
        let name: String
        let path: String
        var id: String { path }
    }

    let path: String
    let parent: String?
    let folders: [Folder]
}

struct RepositoryLookup: Decodable, Equatable {
    let repository: String
}

struct ProjectCreated: Decodable, Equatable {
    let projectId: String
    let note: String?
}

struct WatchThread: Decodable, Identifiable, Equatable {
    struct PendingRequest: Decodable, Equatable {
        let id: String
        let kind: String
    }

    enum State: String, Decodable {
        case approval, question, running, failed, stopped, completed, idle
    }

    let id: String
    let title: String
    let state: State
    let status: String
    let updatedAt: String?
    let lastMessage: String?
    let pendingRequest: PendingRequest?
    let canStop: Bool
    let stopping: Bool
    let device: String?
}

struct ThreadDetail: Decodable, Equatable {
    let id: String
    let title: String
    let state: WatchThread.State
    let status: String
    let canStop: Bool
    let stopping: Bool
    let message: String?
    let messageRole: String?
    let truncated: Bool
    let fullAccess: Bool
    let accessLabel: String
    let canChangeAccess: Bool
    let modelName: String?
    let canChangeModel: Bool
    let canSend: Bool
    let sendBlockedReason: String?
}

struct ThreadAccess: Decodable, Equatable {
    struct Mode: Decodable, Equatable, Identifiable {
        let mode: String
        let label: String
        let description: String
        let raises: Bool
        var id: String { mode }
    }

    let current: String?
    let note: String
    let modes: [Mode]
}

struct UsageReport: Decodable, Equatable {
    struct Provider: Decodable, Equatable, Identifiable {
        let id: String
        let name: String
        let device: String?
        let note: String?
        let windows: [Window]
    }

    struct Window: Decodable, Equatable, Identifiable {
        let id: String
        let label: String
        let usedPercent: Int
        let resets: String?
    }

    let providers: [Provider]
}

struct ModelChoice: Codable, Hashable {
    let instanceId: String
    let model: String
}

struct ModelGroup: Decodable, Equatable, Identifiable {
    struct Model: Decodable, Equatable {
        let slug: String
        let name: String
    }

    let instanceId: String
    let name: String
    let models: [Model]
    var id: String { instanceId }
}

struct ThreadModels: Decodable, Equatable {
    let current: ModelChoice
    let canSwitchProvider: Bool
    let groups: [ModelGroup]
}

struct NewThreadOptions: Decodable, Equatable {
    struct Project: Decodable, Equatable, Identifiable, Hashable {
        let id: String
        let title: String
        let scratch: Bool
        let defaultModel: ModelChoice?
    }

    let projects: [Project]
    let groups: [ModelGroup]
    let defaultRuntimeMode: String
}

struct ApprovalDetail: Decodable, Equatable {
    let threadId: String
    let threadTitle: String
    let requestId: String
    let kind: String
    let prompt: String?
    let truncated: Bool
    let reason: String?
    let appName: String?
    let canApprove: Bool
    let blockedReason: String?
}

struct QuestionDetail: Decodable, Equatable {
    struct Question: Decodable, Equatable, Identifiable {
        struct Option: Decodable, Equatable {
            let label: String
            let description: String?
        }

        let id: String
        let header: String
        let question: String
        let options: [Option]
    }

    let threadId: String
    let threadTitle: String
    let requestId: String
    let questions: [Question]
    let canAnswer: Bool
    let blockedReason: String?
}

/// Identifies a pending request to open, from the list or from a notification.
struct RequestRoute: Hashable, Identifiable {
    enum Kind: Hashable {
        case approval, question
    }

    let threadId: String
    let requestId: String
    let kind: Kind
    var id: String { "\(threadId)/\(requestId)" }
}

/// One sheet at a time: two `.sheet` modifiers on a view can swallow each other.
enum ActiveSheet: Identifiable, Equatable {
    case request(RequestRoute)
    case thread(String)
    case newThread
    case projects
    case usage

    var id: String {
        switch self {
        case let .request(route): return "request/\(route.id)"
        case let .thread(threadId): return "thread/\(threadId)"
        case .newThread: return "new-thread"
        case .projects: return "projects"
        case .usage: return "usage"
        }
    }
}

enum Decision: String {
    case accept, decline
}
