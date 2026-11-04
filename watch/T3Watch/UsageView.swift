import SwiftUI

/// How much of each provider's limits has been used. Read-only: reset credits stay on the phone.
struct UsageView: View {
    @EnvironmentObject private var model: AppModel
    @State private var report: UsageReport?
    @State private var errorText: String?

    var body: some View {
        List {
            if let report {
                ForEach(report.providers) { provider in
                    Section(provider.device.map { "\(provider.name) · \($0)" } ?? provider.name) {
                        ForEach(provider.windows) { window in
                            UsageRow(window: window)
                        }
                        if let note = provider.note {
                            Text(note).font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                if report.providers.isEmpty {
                    Text("No providers are enabled.").font(.footnote).foregroundStyle(.secondary)
                }
            } else if let errorText {
                Text(errorText).font(.footnote).foregroundStyle(.secondary)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Usage")
        .task { await keepFresh() }
        .refreshable { await load() }
    }

    /// The helper can answer before T3's new reading lands, so look again while the screen is open.
    private func keepFresh() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(15))
        }
    }

    private func load() async {
        do {
            report = try await model.usage()
            errorText = nil
        } catch is CancellationError {
            return
        } catch {
            if (error as? URLError)?.code == .cancelled { return }
            // Keep showing the last good copy through a network blip.
            if report == nil { errorText = error.localizedDescription }
        }
    }
}

private struct UsageRow: View {
    let window: UsageReport.Window

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(window.label).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
            Text("\(window.usedPercent)% used").font(.footnote.monospacedDigit())
            ProgressView(value: Double(window.usedPercent), total: 100).tint(color)
            if let resets = window.resets {
                Text(resets).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var color: Color {
        if window.usedPercent >= 90 { return .red }
        if window.usedPercent >= 70 { return .orange }
        return .green
    }
}
