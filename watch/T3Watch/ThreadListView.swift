import SwiftUI

struct ThreadListView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        NavigationStack {
            List {
                banner
                actions
                ForEach(model.threads) { thread in
                    row(for: thread)
                }
                if model.threads.isEmpty, model.connection == .online {
                    Text("Nothing needs you.")
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("T3 Code")
            .refreshable { await model.refresh() }
            .sheet(item: $model.activeSheet) { sheet in
                switch sheet {
                case let .request(route) where route.kind == .question:
                    QuestionView(route: route)
                case let .request(route):
                    ApprovalView(route: route)
                case let .thread(threadId):
                    NavigationStack { ThreadDetailView(threadId: threadId) }
                case .newThread:
                    NavigationStack { NewThreadView() }
                case .projects:
                    NavigationStack { ProjectsView() }
                case .usage:
                    NavigationStack { UsageView() }
                }
            }
        }
    }

    /// Side by side, so whatever needs you still shows without scrolling.
    private var actions: some View {
        HStack(spacing: 6) {
            actionButton("New thread", short: "New", icon: "plus.circle.fill", sheet: .newThread)
            actionButton("Projects", short: "Projects", icon: "folder.fill", sheet: .projects)
            actionButton("Usage", short: "Usage", icon: "gauge.with.dots.needle.33percent", sheet: .usage)
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
    }

    private func actionButton(_ title: String, short: String, icon: String, sheet: ActiveSheet) -> some View {
        Button {
            model.activeSheet = sheet
        } label: {
            VStack(spacing: 2) {
                Image(systemName: icon).font(.body)
                Text(short).font(.caption2)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .disabled(model.connection != .online)
    }

    @ViewBuilder
    private var banner: some View {
        switch model.connection {
        case .loading:
            ProgressView()
        case .online:
            let offline = model.devices.filter { !$0.connected }
            if !offline.isEmpty {
                Label("\(offline.map(\.label).joined(separator: ", ")) offline", systemImage: "bolt.horizontal.circle")
                    .font(.caption2)
                    .foregroundStyle(.orange)
            }
        case .t3Offline:
            Label("T3 server offline", systemImage: "bolt.horizontal.circle")
                .font(.caption2)
                .foregroundStyle(.orange)
        case let .helperUnreachable(detail):
            VStack(alignment: .leading, spacing: 2) {
                Label("Helper unreachable", systemImage: "wifi.exclamationmark")
                    .foregroundStyle(.orange)
                Text(detail).foregroundStyle(.secondary).lineLimit(3)
            }
            .font(.caption2)
        }
    }

    @ViewBuilder
    private func row(for thread: WatchThread) -> some View {
        if thread.state == .approval, let request = thread.pendingRequest {
            Button {
                model.activeSheet = .request(RequestRoute(threadId: thread.id, requestId: request.id, kind: .approval))
            } label: {
                ThreadRow(thread: thread)
            }
        } else if thread.state == .question, let request = thread.pendingRequest {
            Button {
                model.activeSheet = .request(RequestRoute(threadId: thread.id, requestId: request.id, kind: .question))
            } label: {
                ThreadRow(thread: thread)
            }
        } else {
            Button {
                model.activeSheet = .thread(thread.id)
            } label: {
                ThreadRow(thread: thread)
            }
        }
    }
}

struct ThreadRow: View {
    let thread: WatchThread

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: icon).foregroundStyle(color)
                Text(label).font(.caption2).foregroundStyle(color)
            }
            Text(thread.title)
                .font(.footnote)
                .lineLimit(2)
            if let device = thread.device {
                Label(device, systemImage: "desktopcomputer")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            if thread.state != .approval, thread.state != .question, let message = thread.lastMessage {
                Text(message)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }

    private var label: String {
        switch thread.state {
        case .approval: return "Needs approval"
        case .question: return "Question"
        case .running:
            if thread.stopping { return "Stopping" }
            return thread.status == "waiting" ? "Waiting" : "Running"
        case .failed: return "Failed"
        case .stopped: return "Stopped"
        case .completed: return "Done"
        case .idle: return "Idle"
        }
    }

    private var icon: String {
        switch thread.state {
        case .approval: return "exclamationmark.shield.fill"
        case .question: return "questionmark.bubble.fill"
        case .running: return "circle.dotted"
        case .failed: return "xmark.octagon.fill"
        case .stopped: return "stop.circle.fill"
        case .completed: return "checkmark.circle.fill"
        case .idle: return "moon.zzz"
        }
    }

    private var color: Color {
        switch thread.state {
        case .approval: return .orange
        case .question: return .yellow
        case .running: return .blue
        case .failed: return .red
        case .stopped: return .secondary
        case .completed: return .green
        case .idle: return .secondary
        }
    }
}
