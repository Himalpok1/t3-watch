import SwiftUI
import WatchKit

/// Goes through the questions one at a time, then shows every choice before anything is sent.
struct QuestionView: View {
    let route: RequestRoute

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var detail: QuestionDetail?
    @State private var loadError: String?
    @State private var actionError: String?
    @State private var selections: [String: Int] = [:]
    @State private var step = 0
    @State private var isSending = false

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
    }

    @ViewBuilder
    private func content(_ detail: QuestionDetail) -> some View {
        Text(detail.threadTitle).font(.caption2).foregroundStyle(.secondary)
        if !detail.canAnswer {
            blocked(detail)
        } else if step < detail.questions.count {
            questionStep(detail.questions[step], number: step + 1, total: detail.questions.count)
        } else {
            review(detail)
        }
    }

    @ViewBuilder
    private func blocked(_ detail: QuestionDetail) -> some View {
        ForEach(detail.questions) { question in
            Text(question.question).font(.footnote)
        }
        if let reason = detail.blockedReason {
            Label(reason, systemImage: "iphone").font(.caption2).foregroundStyle(.yellow)
        }
        StopThreadButton(threadId: route.threadId)
    }

    @ViewBuilder
    private func questionStep(_ question: QuestionDetail.Question, number: Int, total: Int) -> some View {
        Text(total > 1 ? "\(question.header) (\(number) of \(total))" : question.header)
            .font(.caption2)
            .foregroundStyle(.yellow)
        Text(question.question).font(.footnote)
        ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
            Button {
                selections[question.id] = index
                step += 1
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label).font(.footnote)
                    if let description = option.description {
                        Text(description).font(.caption2).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        if step > 0 {
            Button("Back") { step -= 1 }
        }
        StopThreadButton(threadId: route.threadId)
    }

    @ViewBuilder
    private func review(_ detail: QuestionDetail) -> some View {
        Text("Send these answers?").font(.headline).foregroundStyle(.orange)
        ForEach(detail.questions) { question in
            VStack(alignment: .leading, spacing: 2) {
                Text(question.header).font(.caption2).foregroundStyle(.secondary)
                Text(label(for: question)).font(.footnote)
            }
        }
        if let actionError {
            Text(actionError).font(.caption2).foregroundStyle(.red)
        }
        Button("Send") { send() }
            .tint(.green)
            .disabled(isSending)
        Button("Back") { step -= 1 }
            .disabled(isSending)
    }

    private func label(for question: QuestionDetail.Question) -> String {
        guard let index = selections[question.id], question.options.indices.contains(index) else { return "" }
        return question.options[index].label
    }

    private func load() async {
        do {
            detail = try await model.question(for: route)
        } catch let error as HelperError where error.isNotPending {
            loadError = "Already answered."
        } catch {
            loadError = error.localizedDescription
        }
    }

    private func send() {
        isSending = true
        actionError = nil
        Task {
            defer { isSending = false }
            do {
                try await model.answer(route: route, selections: selections)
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
