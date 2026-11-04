import SwiftUI
import WatchKit

/// Dictate, read it back, then send. If a run is active T3 steers or queues it, as on the phone.
struct ReplyView: View {
    let threadId: String
    let threadTitle: String
    let fullAccess: Bool

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    // Kept across retries, so resending after a lost reply can't deliver the message twice.
    @State private var key = UUID().uuidString.lowercased()
    @State private var isSending = false
    @State private var errorText: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(threadTitle).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
                if !text.isEmpty {
                    PromptReview(text: text)
                    if fullAccess { FullAccessWarning() }
                }
                PromptInput(text: $text)
                    .onChange(of: text) { _, _ in key = UUID().uuidString.lowercased() }
                if let errorText {
                    Text(errorText).font(.caption2).foregroundStyle(.red)
                }
                if !text.isEmpty {
                    Button("Send") { send() }
                        .tint(.green)
                        .disabled(isSending)
                }
            }
        }
        .navigationTitle("Reply")
    }

    private func send() {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                try await model.sendMessage(threadId: threadId, key: key, text: text)
                WKInterfaceDevice.current().play(.success)
                dismiss()
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
