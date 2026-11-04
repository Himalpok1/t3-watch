import SwiftUI
import WatchKit

/// Asks which device only when there's more than one, then picks the project.
struct NewThreadView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        let connected = model.devices.filter(\.connected)
        if connected.count > 1 {
            List(connected) { device in
                NavigationLink(device.label) { NewThreadProjectsView(deviceId: device.id) }
            }
            .navigationTitle("Which device?")
        } else {
            NewThreadProjectsView(deviceId: connected.first?.id ?? "local")
        }
    }
}

/// Pick a project, then the prompt, model and access on one screen before starting.
struct NewThreadProjectsView: View {
    let deviceId: String

    @EnvironmentObject private var model: AppModel
    @State private var options: NewThreadOptions?
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let options {
                ForEach(options.projects) { project in
                    NavigationLink {
                        NewThreadComposeView(deviceId: deviceId, project: project, options: options)
                    } label: {
                        Label(project.title, systemImage: project.scratch ? "tray" : "folder").font(.footnote)
                    }
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle("New thread")
        .task { await load() }
    }

    private func load() async {
        do {
            options = try await model.newThreadOptions(deviceId: deviceId)
        } catch {
            errorText = error.localizedDescription
        }
    }
}

struct NewThreadComposeView: View {
    let deviceId: String
    let project: NewThreadOptions.Project
    let options: NewThreadOptions

    @EnvironmentObject private var model: AppModel
    @State private var text = ""
    @State private var key = UUID().uuidString.lowercased()
    @State private var choice: ModelChoice?
    @State private var fullAccess = false
    @State private var isSending = false
    @State private var errorText: String?
    @State private var didSetDefaults = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(project.title).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
                if !text.isEmpty {
                    PromptReview(text: text)
                }
                PromptInput(text: $text)
                    .onChange(of: text) { _, _ in key = UUID().uuidString.lowercased() }
                NavigationLink {
                    List {
                        ModelList(groups: options.groups, current: choice) { picked in
                            choice = picked
                        }
                    }
                    .navigationTitle("Model")
                } label: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Model").font(.caption2).foregroundStyle(.secondary)
                        Text(modelName).font(.footnote).lineLimit(2)
                    }
                }
                Toggle("Full access", isOn: $fullAccess).font(.footnote)
                if fullAccess {
                    FullAccessWarning()
                } else {
                    Label("Asks you before running commands.", systemImage: "checkmark.shield")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                if let errorText {
                    Text(errorText).font(.caption2).foregroundStyle(.red)
                }
                if !text.isEmpty {
                    Button("Start") { start() }
                        .tint(.green)
                        .disabled(isSending || choice == nil)
                }
            }
        }
        .navigationTitle("New thread")
        .onAppear {
            guard !didSetDefaults else { return }
            didSetDefaults = true
            choice = project.defaultModel
            fullAccess = options.defaultRuntimeMode == "full-access"
        }
    }

    private var modelName: String {
        guard let choice else { return "Choose" }
        let group = options.groups.first { $0.instanceId == choice.instanceId }
        return group?.models.first { $0.slug == choice.model }?.name ?? choice.model
    }

    private func start() {
        guard let choice else { return }
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                try await model.startThread(
                    deviceId: deviceId,
                    key: key,
                    projectId: project.id,
                    text: text,
                    runtimeMode: fullAccess ? "full-access" : "approval-required",
                    model: choice
                )
                WKInterfaceDevice.current().play(.success)
                model.activeSheet = nil
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
