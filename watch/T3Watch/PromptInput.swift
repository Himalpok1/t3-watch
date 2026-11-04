import SwiftUI

/// A button that opens the system's text input, where the mic starts dictation. Scribble and the
/// keyboard are there too. What comes back always goes through a review step before it's sent.
struct PromptInput: View {
    @Binding var text: String
    var prompt = "What should the agent do?"
    var seedKey = "UI_TEST_DRAFT"

    var body: some View {
        TextFieldLink(text.isEmpty ? "Speak or type" : "Change", prompt: Text(prompt)) { entered in
            let trimmed = entered.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { text = trimmed }
        }
        .onAppear(perform: seedForUITests)
    }

    private func seedForUITests() {
        // UI tests can't drive the system dictation sheet, so they hand the text in directly.
        #if DEBUG
        if text.isEmpty, let seeded = ProcessInfo.processInfo.environment[seedKey] {
            text = seeded
        }
        #endif
    }
}

/// Shown wherever a prompt is about to reach an agent that won't ask before acting.
struct FullAccessWarning: View {
    var body: some View {
        Label("Full access: the agent can run commands without asking.", systemImage: "exclamationmark.triangle.fill")
            .font(.caption2)
            .foregroundStyle(.orange)
    }
}

/// The words as heard, so a dictation mistake gets caught before an agent acts on it.
struct PromptReview: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote)
            .padding(6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
    }
}
