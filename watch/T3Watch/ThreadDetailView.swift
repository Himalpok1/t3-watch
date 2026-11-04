import SwiftUI

/// Read-only: a thread's status and latest message, with Stop while it's running.
struct ThreadDetailView: View {
    let threadId: String

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var detail: ThreadDetail?
    @State private var errorText: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let detail {
                    content(detail)
                } else if let errorText {
                    Text(errorText).font(.footnote).foregroundStyle(.secondary)
                    Button("Close") { dismiss() }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .task { await keepFresh() }
        // Coming back from the model or access list shouldn't show the old one until the next poll.
        .onAppear { Task { await refresh() } }
    }

    @ViewBuilder
    private func content(_ detail: ThreadDetail) -> some View {
        Text(statusLabel(detail)).font(.caption2).foregroundStyle(.secondary)
        Text(detail.title).font(.headline)
        if !detail.canChangeAccess, detail.fullAccess {
            Label("Full access", systemImage: "exclamationmark.triangle.fill")
                .font(.caption2)
                .foregroundStyle(.orange)
        }
        if detail.canSend {
            NavigationLink {
                ReplyView(threadId: threadId, threadTitle: detail.title, fullAccess: detail.fullAccess)
            } label: {
                Label("Reply", systemImage: "mic.fill")
            }
        } else if let reason = detail.sendBlockedReason {
            Label(reason, systemImage: "info.circle").font(.caption2).foregroundStyle(.secondary)
        }
        if detail.canChangeModel {
            NavigationLink {
                ThreadModelView(threadId: threadId)
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Model").font(.caption2).foregroundStyle(.secondary)
                    Text(detail.modelName ?? "Choose").font(.footnote).lineLimit(2)
                }
            }
        }
        if detail.canChangeAccess {
            NavigationLink {
                ThreadAccessView(threadId: threadId)
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Access").font(.caption2).foregroundStyle(.secondary)
                    if detail.fullAccess {
                        Label(detail.accessLabel, systemImage: "exclamationmark.triangle.fill")
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    } else {
                        Text(detail.accessLabel).font(.footnote)
                    }
                }
            }
        }
        if detail.canStop {
            StopThreadButton(threadId: threadId)
        } else if detail.stopping {
            Label("Stopping", systemImage: "hourglass").font(.caption2).foregroundStyle(.orange)
        }
        if let message = detail.message {
            if detail.messageRole == "user" {
                Text("You").font(.caption2).foregroundStyle(.secondary)
            }
            Text(message).font(.footnote)
            if detail.truncated {
                Label("Read the rest on your phone.", systemImage: "iphone")
                    .font(.caption2)
                    .foregroundStyle(.yellow)
            }
        } else {
            Text("No messages yet.").font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func statusLabel(_ detail: ThreadDetail) -> String {
        switch detail.state {
        case .approval: return "Needs approval"
        case .question: return "Question"
        case .running: return detail.status == "waiting" ? "Waiting" : "Running"
        case .failed: return "Failed"
        case .stopped: return "Stopped"
        case .completed: return "Done"
        case .idle: return "Idle"
        }
    }

    private func keepFresh() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(5))
        }
    }

    private func refresh() async {
        do {
            detail = try await model.thread(id: threadId)
            errorText = nil
        } catch let error as HelperError where error.isThreadGone {
            detail = nil
            errorText = "This thread is gone."
        } catch is CancellationError {
            return
        } catch {
            if (error as? URLError)?.code == .cancelled { return }
            // Keep showing the last good copy through a network blip.
            if detail == nil { errorText = error.localizedDescription }
        }
    }
}
