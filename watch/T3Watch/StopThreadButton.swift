import SwiftUI
import WatchKit

/// Stop needs a second tap, and the second tap says what it also stops.
struct StopThreadButton: View {
    let threadId: String

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var isSending = false
    @State private var errorText: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            Button("Stop thread", role: .destructive) { confirming = true }
                .disabled(isSending)
        }
        .confirmationDialog("Stop this thread and any subtasks?", isPresented: $confirming) {
            Button("Stop", role: .destructive) { stop() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func stop() {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                try await model.stop(threadId: threadId)
                WKInterfaceDevice.current().play(.success)
                dismiss()
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
