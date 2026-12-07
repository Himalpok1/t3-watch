import SwiftUI
import WatchKit

/// Changes how much a thread may do without asking. More access takes a second tap.
struct ThreadAccessView: View {
    let threadId: String

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var access: ThreadAccess?
    @State private var errorText: String?
    @State private var isSending = false
    @State private var pendingRaise: ThreadAccess.Mode?

    var body: some View {
        List {
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let access {
                Text(access.note).font(.caption2).foregroundStyle(.secondary)
                ForEach(access.modes) { mode in
                    Button {
                        pick(mode, current: access.current)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(mode.label).font(.footnote)
                                Text(mode.description).font(.caption2).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if mode.mode == access.current {
                                Image(systemName: "checkmark").foregroundStyle(.green)
                            }
                        }
                    }
                    .disabled(isSending)
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle("Access")
        .task { await load() }
        .confirmationDialog(
            pendingRaise.map { "\($0.label): \($0.description)" } ?? "",
            isPresented: Binding(get: { pendingRaise != nil }, set: { if !$0 { pendingRaise = nil } })
        ) {
            Button("Change access") {
                if let pendingRaise { apply(pendingRaise) }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func pick(_ mode: ThreadAccess.Mode, current: String?) {
        if mode.mode == current {
            dismiss()
        } else if mode.raises {
            pendingRaise = mode
        } else {
            apply(mode)
        }
    }

    private func load() async {
        do {
            access = try await model.threadAccess(threadId: threadId)
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func apply(_ mode: ThreadAccess.Mode) {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                try await model.setThreadAccess(threadId: threadId, mode: mode.mode)
                WKInterfaceDevice.current().play(.success)
                dismiss()
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
