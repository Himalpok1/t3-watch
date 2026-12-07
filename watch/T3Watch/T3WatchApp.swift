import SwiftUI

@main
struct T3WatchApp: App {
    @WKApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                // Polling only runs while the app is on screen; push covers the rest.
                .task(id: scenePhase) {
                    guard scenePhase == .active else { return }
                    await model.pollWhileActive()
                }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        #if DEBUG
        if CommandLine.arguments.contains("--complication-gallery") {
            ComplicationGallery()
        } else {
            content
        }
        #else
        content
        #endif
    }

    @ViewBuilder
    private var content: some View {
        if model.isPaired {
            ThreadListView()
                .task { await model.syncComplication() }
        } else {
            PairingView()
        }
    }
}
