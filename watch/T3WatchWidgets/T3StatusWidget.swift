import SwiftUI
import WidgetKit

struct StatusEntry: TimelineEntry {
    let date: Date
    let state: ComplicationState
    let relevance: TimelineEntryRelevance?
}

struct StatusProvider: TimelineProvider {
    /// A count older than this could be badly wrong, so the complication stops showing one.
    private static let trustFor: TimeInterval = 60 * 60
    private static let refreshEvery: TimeInterval = 15 * 60
    private static let cacheKey = "lastSummary"
    private static let cacheDateKey = "lastSummaryDate"

    func placeholder(in context: Context) -> StatusEntry {
        StatusEntry(
            date: .now,
            state: .summary(WatchSummary(connected: true, needsYou: 1, running: 2, failed: 0, top: .init(title: "T3 Code", state: "running"))),
            relevance: nil
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(await current().entry) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        Task {
            let now = await current()
            var entries = [now.entry]
            // If nothing refreshes it in time, it turns to "?" by itself rather than go on claiming a count.
            if let expiry = now.expires {
                entries.append(StatusEntry(date: expiry, state: .stale, relevance: nil))
            }
            completion(Timeline(entries: entries, policy: .after(Date.now.addingTimeInterval(Self.refreshEvery))))
        }
    }

    private func current() async -> (entry: StatusEntry, expires: Date?) {
        do {
            guard let summary = try await SummaryClient.fetch() else {
                return (StatusEntry(date: .now, state: .unpaired, relevance: nil), nil)
            }
            save(summary)
            return (entry(summary), Date.now.addingTimeInterval(Self.trustFor))
        } catch {
            // Offline for a moment: keep showing what we last knew, for as long as it can be trusted.
            guard let cached = loadCached(), Date.now < cached.expires else {
                return (StatusEntry(date: .now, state: .stale, relevance: nil), nil)
            }
            return (entry(cached.summary), cached.expires)
        }
    }

    private func entry(_ summary: WatchSummary) -> StatusEntry {
        // Puts it near the top of the Smart Stack when something needs you, and out of the way when not.
        let score: Float = summary.needsYou > 0 ? 100 : summary.failed > 0 ? 40 : summary.running > 0 ? 10 : 0
        return StatusEntry(date: .now, state: .summary(summary), relevance: TimelineEntryRelevance(score: score))
    }

    private func save(_ summary: WatchSummary) {
        guard let data = try? JSONEncoder().encode(summary) else { return }
        UserDefaults.standard.set(data, forKey: Self.cacheKey)
        UserDefaults.standard.set(Date.now, forKey: Self.cacheDateKey)
    }

    private func loadCached() -> (summary: WatchSummary, expires: Date)? {
        guard let data = UserDefaults.standard.data(forKey: Self.cacheKey),
              let date = UserDefaults.standard.object(forKey: Self.cacheDateKey) as? Date,
              let summary = try? JSONDecoder().decode(WatchSummary.self, from: data)
        else { return nil }
        return (summary, date.addingTimeInterval(Self.trustFor))
    }
}

struct StatusPushHandler: WidgetPushHandler {
    func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
        Task { await SummaryClient.register(widgetPushToken: pushInfo.token) }
    }
}

struct StatusEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: StatusEntry

    var body: some View {
        ComplicationView(state: entry.state, family: family)
            .containerBackground(for: .widget) { Color.clear }
    }
}

@main
struct T3StatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKinds.status, provider: StatusProvider()) { entry in
            StatusEntryView(entry: entry)
        }
        .configurationDisplayName("T3 Code")
        .description("How many agents need you, and what's running.")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline, .accessoryRectangular])
        .pushHandler(StatusPushHandler.self)
    }
}
