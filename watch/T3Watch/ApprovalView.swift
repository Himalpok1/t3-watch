import SwiftUI
import WatchKit

struct ApprovalView: View {
    let route: RequestRoute

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var detail: ApprovalDetail?
    @State private var loadError: String?
    @State private var actionError: String?
    @State private var isSending = false
    @State private var confirmingApprove = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let detail {
                    content(detail)
                } else if let loadError {
                    Text(loadError).font(.footnote).foregroundStyle(.secondary)
                    Button("Close") { dismiss() }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .task { await load() }
        .confirmationDialog(confirmTitle, isPresented: $confirmingApprove) {
            Button("Approve") { send(.accept) }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var confirmTitle: String {
        detail?.kind == "command" ? "Run this command?" : "Approve this request?"
    }

    @ViewBuilder
    private func content(_ detail: ApprovalDetail) -> some View {
        Text(title(for: detail.kind)).font(.headline).foregroundStyle(.orange)
        Text(detail.threadTitle).font(.caption2).foregroundStyle(.secondary)
        if let app = detail.appName {
            Text(app).font(.caption2)
        }
        if let prompt = detail.prompt {
            Text(prompt)
                .font(.system(.footnote, design: .monospaced))
                .padding(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
        }
        if let reason = detail.reason {
            Text(reason).font(.caption2).foregroundStyle(.secondary)
        }
        if let blocked = detail.blockedReason {
            Label(blocked, systemImage: "iphone").font(.caption2).foregroundStyle(.yellow)
        }
        if let actionError {
            Text(actionError).font(.caption2).foregroundStyle(.red)
        }
        if detail.canApprove {
            Button("Approve") { confirmingApprove = true }
                .tint(.green)
                .disabled(isSending)
        }
        Button("Decline", role: .destructive) { send(.decline) }
            .disabled(isSending)
    }

    private func title(for kind: String) -> String {
        switch kind {
        case "command": return "Run command?"
        case "file-read": return "Read files?"
        case "file-change": return "Change files?"
        default: return "Approval needed"
        }
    }

    private func load() async {
        do {
            detail = try await model.detail(for: route)
        } catch let error as HelperError where error.isNotPending {
            loadError = "Already answered."
        } catch {
            loadError = error.localizedDescription
        }
    }

    private func send(_ decision: Decision) {
        isSending = true
        actionError = nil
        Task {
            defer { isSending = false }
            do {
                try await model.respond(route: route, decision: decision)
                WKInterfaceDevice.current().play(.success)
                dismiss()
            } catch let error as HelperError where error.isNotPending {
                loadError = "Already answered."
                detail = nil
            } catch {
                WKInterfaceDevice.current().play(.failure)
                actionError = error.localizedDescription
            }
        }
    }
}
