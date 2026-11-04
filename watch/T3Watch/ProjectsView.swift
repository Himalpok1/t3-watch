import SwiftUI
import WatchKit

/// Every project on every connected device, with a way to add more.
struct ProjectsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var groups: [ProjectGroup]?
    @State private var errorText: String?

    var body: some View {
        List {
            NavigationLink {
                AddProjectView()
            } label: {
                Label("Add project", systemImage: "plus.circle.fill")
            }
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let groups {
                ForEach(groups) { group in
                    Section(groups.count > 1 ? group.device.label : "") {
                        if !group.device.connected {
                            Label("Offline", systemImage: "bolt.horizontal.circle")
                                .font(.caption2)
                                .foregroundStyle(.orange)
                        }
                        ForEach(group.projects) { project in
                            NavigationLink {
                                ProjectDetailView(project: project, deviceId: group.device.id)
                            } label: {
                                ProjectRowView(project: project)
                            }
                        }
                    }
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle("Projects")
        // Coming back should show a project just added, or a clone that moved on.
        .onAppear { Task { await load() } }
    }

    private func load() async {
        do {
            groups = try await model.projects().groups
            errorText = nil
        } catch {
            if groups == nil { errorText = error.localizedDescription }
        }
    }
}

private struct ProjectRowView: View {
    let project: ProjectRow

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(project.title).font(.footnote).lineLimit(2)
            if let clone = project.clone {
                Text(cloneText(clone))
                    .font(.caption2)
                    .foregroundStyle(clone.phase == "failed" ? Color.red : Color.blue)
                    .lineLimit(2)
            } else {
                Text(summary).font(.caption2).foregroundStyle(project.needsYou > 0 ? Color.orange : Color.secondary)
            }
        }
    }

    private var summary: String {
        if project.needsYou > 0 { return "\(project.needsYou) need\(project.needsYou == 1 ? "s" : "") you" }
        if project.running > 0 { return "\(project.running) running" }
        if project.threadCount == 0 { return "No threads" }
        return "\(project.threadCount) thread\(project.threadCount == 1 ? "" : "s")"
    }

    private func cloneText(_ clone: ProjectRow.Clone) -> String {
        switch clone.phase {
        case "failed": return "Clone failed: \(clone.error ?? "see your phone")"
        case "cancelled": return "Clone cancelled"
        default: return clone.percent.map { "Cloning \($0)%" } ?? "Cloning"
        }
    }
}

/// A project's threads, including older ones the main list leaves out.
struct ProjectDetailView: View {
    let project: ProjectRow
    let deviceId: String

    @EnvironmentObject private var model: AppModel
    @State private var threads: [WatchThread]?
    @State private var options: NewThreadOptions?
    @State private var errorText: String?

    var body: some View {
        List {
            if let optionProject, let options {
                NavigationLink {
                    NewThreadComposeView(deviceId: deviceId, project: optionProject, options: options)
                } label: {
                    Label("New thread", systemImage: "plus.circle.fill")
                }
            }
            if let error = project.clone?.error {
                Text(error).font(.caption2).foregroundStyle(.red)
            }
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let threads {
                if threads.isEmpty {
                    Text("No threads yet.").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(threads) { thread in
                    NavigationLink {
                        destination(for: thread)
                    } label: {
                        ThreadRow(thread: thread)
                    }
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle(project.title)
        .onAppear { Task { await load() } }
    }

    /// Project rows carry fewer details than the new thread screen needs, so match them up.
    private var optionProject: NewThreadOptions.Project? {
        options?.projects.first { $0.id == project.id }
    }

    @ViewBuilder
    private func destination(for thread: WatchThread) -> some View {
        if thread.state == .approval, let request = thread.pendingRequest {
            ApprovalView(route: RequestRoute(threadId: thread.id, requestId: request.id, kind: .approval))
        } else if thread.state == .question, let request = thread.pendingRequest {
            QuestionView(route: RequestRoute(threadId: thread.id, requestId: request.id, kind: .question))
        } else {
            ThreadDetailView(threadId: thread.id)
        }
    }

    private func load() async {
        do {
            async let loadedThreads = model.projectThreads(projectId: project.id)
            async let loadedOptions = model.newThreadOptions(deviceId: deviceId)
            threads = try await loadedThreads.threads
            options = try await loadedOptions
            errorText = nil
        } catch {
            if threads == nil { errorText = error.localizedDescription }
        }
    }
}

/// The phone's three ways in: a new folder, one already on the device, or a repository.
struct AddProjectView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        let connected = model.devices.filter(\.connected)
        if connected.count > 1 {
            List(connected) { device in
                NavigationLink(device.label) { AddProjectSourceView(deviceId: device.id) }
            }
            .navigationTitle("Which device?")
        } else {
            AddProjectSourceView(deviceId: connected.first?.id ?? "local")
        }
    }
}

struct AddProjectSourceView: View {
    let deviceId: String

    var body: some View {
        List {
            NavigationLink {
                NewProjectView(deviceId: deviceId)
            } label: {
                Label("New project", systemImage: "sparkles")
            }
            NavigationLink {
                FolderBrowserView(deviceId: deviceId, path: nil)
            } label: {
                Label("Existing folder", systemImage: "folder")
            }
            NavigationLink {
                CloneRepositoryView(deviceId: deviceId)
            } label: {
                Label("Clone repository", systemImage: "arrow.down.circle")
            }
        }
        .navigationTitle("Add project")
    }
}

/// Shared end of all three: close everything and show what happened.
@MainActor
private func finishAddingProject(_ model: AppModel) {
    WKInterfaceDevice.current().play(.success)
    model.activeSheet = nil
}

struct NewProjectView: View {
    let deviceId: String

    @EnvironmentObject private var model: AppModel
    @State private var name = ""
    @State private var isSending = false
    @State private var errorText: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if !name.isEmpty {
                    PromptReview(text: name)
                }
                PromptInput(text: $name, prompt: "Project name", seedKey: "UI_TEST_PROJECT_NAME")
                Text("Makes a new folder with a git repo.").font(.caption2).foregroundStyle(.secondary)
                if let errorText {
                    Text(errorText).font(.caption2).foregroundStyle(.red)
                }
                if !name.isEmpty {
                    Button("Create") { create() }
                        .tint(.green)
                        .disabled(isSending)
                }
            }
        }
        .navigationTitle("New project")
    }

    private func create() {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                _ = try await model.createProject(fields: ["deviceId": deviceId, "kind": "new", "name": name])
                finishAddingProject(model)
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}

/// Opens one folder at a time. Adding is on the folder you're in, so nothing is added by a stray tap on a row.
struct FolderBrowserView: View {
    let deviceId: String
    let path: String?

    @EnvironmentObject private var model: AppModel
    @State private var listing: FolderListing?
    @State private var key = UUID().uuidString.lowercased()
    @State private var isSending = false
    @State private var confirming = false
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText {
                Text(errorText).font(.caption2).foregroundStyle(.red)
            }
            if let listing {
                Text(listing.path).font(.caption2).foregroundStyle(.secondary).lineLimit(3)
                Button("Add this folder") { confirming = true }
                    .tint(.green)
                    .disabled(isSending)
                ForEach(listing.folders) { folder in
                    NavigationLink {
                        FolderBrowserView(deviceId: deviceId, path: folder.path)
                    } label: {
                        Label(folder.name, systemImage: "folder").font(.footnote)
                    }
                    .accessibilityIdentifier("folder-\(folder.name)")
                }
                if listing.folders.isEmpty {
                    Text("No folders inside.").font(.footnote).foregroundStyle(.secondary)
                }
            } else if errorText == nil {
                ProgressView()
            }
        }
        .navigationTitle("Folder")
        .task { await load() }
        .confirmationDialog("Add \(listing?.path ?? "this folder") as a project?", isPresented: $confirming) {
            Button("Add") { add() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func load() async {
        do {
            listing = try await model.folders(deviceId: deviceId, path: path)
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func add() {
        guard let listing else { return }
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                _ = try await model.createProject(fields: ["deviceId": deviceId, "kind": "folder", "key": key, "path": listing.path])
                finishAddingProject(model)
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}

/// Looks the repository up first, so a misheard name fails here rather than after a clone starts.
struct CloneRepositoryView: View {
    let deviceId: String

    @EnvironmentObject private var model: AppModel
    @State private var input = ""
    @State private var found: String?
    @State private var key = UUID().uuidString.lowercased()
    @State private var isSending = false
    @State private var errorText: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if !input.isEmpty {
                    PromptReview(text: found ?? input)
                }
                PromptInput(text: $input, prompt: "owner/repo", seedKey: "UI_TEST_REPO")
                    .onChange(of: input) { _, _ in
                        found = nil
                        key = UUID().uuidString.lowercased()
                    }
                Text("From GitHub, as owner/repo. Saying \"slash\" works.").font(.caption2).foregroundStyle(.secondary)
                if let errorText {
                    Text(errorText).font(.caption2).foregroundStyle(.red)
                }
                if let found {
                    Button("Clone \(found)") { clone(found) }
                        .tint(.green)
                        .disabled(isSending)
                } else if !input.isEmpty {
                    Button("Find repository") { lookup() }
                        .disabled(isSending)
                }
            }
        }
        .navigationTitle("Clone")
    }

    private func lookup() {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                found = try await model.lookupRepository(deviceId: deviceId, repository: input).repository
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }

    private func clone(_ repository: String) {
        isSending = true
        errorText = nil
        Task {
            defer { isSending = false }
            do {
                _ = try await model.createProject(fields: ["deviceId": deviceId, "kind": "clone", "key": key, "repository": repository])
                finishAddingProject(model)
            } catch {
                WKInterfaceDevice.current().play(.failure)
                errorText = error.localizedDescription
            }
        }
    }
}
