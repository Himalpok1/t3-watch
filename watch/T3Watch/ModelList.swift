import SwiftUI

/// Models grouped by provider, with the current one ticked.
struct ModelList: View {
    let groups: [ModelGroup]
    let current: ModelChoice?
    var disabled = false
    let onPick: (ModelChoice) -> Void

    var body: some View {
        ForEach(groups) { group in
            Section(group.name) {
                ForEach(group.models, id: \.slug) { model in
                    Button {
                        onPick(ModelChoice(instanceId: group.instanceId, model: model.slug))
                    } label: {
                        HStack {
                            Text(model.name).font(.footnote)
                            Spacer()
                            if current == ModelChoice(instanceId: group.instanceId, model: model.slug) {
                                Image(systemName: "checkmark").foregroundStyle(.green)
                            }
                        }
                    }
                    .disabled(disabled)
                }
            }
        }
    }
}

/// Changes a thread's model. A different provider means a handoff, so that takes a second tap.
struct ThreadModelView: View {
    let threadId: String

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var models: ThreadModels?
    @State private var errorText: String?
    @State private var isSending = false
    @State private var pendingSwitch: ModelChoice?

    var body: some View {
        List {
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let models {
                if !models.canSwitchProvider {
                    Label("Can't change provider right now.", systemImage: "lock.fill")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                ModelList(groups: models.groups, current: models.current, disabled: isSending) { choice in
                    if choice == models.current {
                        dismiss()
                    } else if choice.instanceId != models.current.instanceId {
                        pendingSwitch = choice
                    } else {
                        apply(choice)
                    }
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle("Model")
        .task { await load() }
        .confirmationDialog(
            "Switch provider? T3 hands this thread over to the new agent.",
            isPresented: Binding(get: { pendingSwitch != nil }, set: { if !$0 { pendingSwitch = nil } })
        ) {
            Button("Switch") {
                if let pendingSwitch { apply(pendingSwitch) }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func load() async {
        do {
            models = try await model.threadModels(threadId: threadId)
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func apply(_ choice: ModelChoice) {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                try await model.setModel(threadId: threadId, choice: choice)
                WKInterfaceDevice.current().play(.success)
                dismiss()
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
