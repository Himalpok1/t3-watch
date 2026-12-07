import SwiftUI
import WidgetKit

private struct Glance {
    let count: Int?
    let icon: String
    let color: Color
    let line: String

    init(_ state: ComplicationState) {
        switch state {
        case .unpaired:
            self.init(count: nil, icon: "applewatch", color: .secondary, line: "Open to pair")
        case .stale:
            self.init(count: nil, icon: "questionmark", color: .secondary, line: "Not updated")
        case let .summary(summary):
            if !summary.connected {
                self.init(count: nil, icon: "bolt.horizontal.circle", color: .orange, line: "T3 offline")
            } else if summary.needsYou > 0 {
                self.init(count: summary.needsYou, icon: "exclamationmark.shield.fill", color: .orange, line: "\(summary.needsYou) need\(summary.needsYou == 1 ? "s" : "") you")
            } else if summary.failed > 0 {
                self.init(count: summary.failed, icon: "xmark.octagon.fill", color: .red, line: "\(summary.failed) failed")
            } else if summary.running > 0 {
                self.init(count: summary.running, icon: "circle.dotted", color: .blue, line: "\(summary.running) running")
            } else {
                self.init(count: nil, icon: "checkmark", color: .green, line: "All clear")
            }
        }
    }

    private init(count: Int?, icon: String, color: Color, line: String) {
        self.count = count
        self.icon = icon
        self.color = color
        self.line = line
    }
}

/// One view for every watch face slot. The family is passed in so the app can preview them.
struct ComplicationView: View {
    let state: ComplicationState
    let family: WidgetFamily

    private var glance: Glance { Glance(state) }

    var body: some View {
        switch family {
        case .accessoryCircular: circular
        case .accessoryCorner: corner
        case .accessoryInline: inline
        default: rectangular
        }
    }

    private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            if let count = glance.count {
                VStack(spacing: 0) {
                    Image(systemName: glance.icon).font(.system(size: 11, weight: .semibold))
                    Text("\(min(count, 99))")
                        .font(.system(size: 19, weight: .bold, design: .rounded))
                        .minimumScaleFactor(0.6)
                }
                .foregroundStyle(glance.color)
                .widgetAccentable()
            } else {
                Image(systemName: glance.icon)
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(glance.color)
                    .widgetAccentable()
            }
        }
    }

    private var corner: some View {
        Group {
            if let count = glance.count {
                Text("\(min(count, 99))")
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .minimumScaleFactor(0.6)
            } else {
                Image(systemName: glance.icon).font(.system(size: 20, weight: .semibold))
            }
        }
        .foregroundStyle(glance.color)
        .widgetAccentable()
        .widgetLabel(glance.line)
    }

    private var inline: some View {
        Label(glance.line.hasPrefix("T3") ? glance.line : "T3: \(glance.line)", systemImage: glance.icon)
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                Image(systemName: glance.icon)
                Text(glance.line).fontWeight(.semibold)
            }
            .font(.system(.footnote, design: .rounded))
            .foregroundStyle(glance.color)
            .widgetAccentable()
            Text(detail)
                .font(.system(.footnote, design: .rounded))
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var detail: String {
        switch state {
        case .unpaired: return "T3 Code"
        case .stale: return "Open the app to refresh."
        case let .summary(summary):
            if !summary.connected { return "Agents may still be running." }
            return summary.top?.title ?? "No agents running."
        }
    }
}

#if DEBUG
/// Every state in every slot, on one screen, because UI tests can't reach the watch face.
struct ComplicationGallery: View {
    private let states: [(String, ComplicationState)] = [
        ("needs", .summary(WatchSummary(connected: true, needsYou: 2, running: 1, failed: 0, top: .init(title: "Fix the flaky login test", state: "approval")))),
        ("running", .summary(WatchSummary(connected: true, needsYou: 0, running: 3, failed: 0, top: .init(title: "Refactor the settings page", state: "running")))),
        ("failed", .summary(WatchSummary(connected: true, needsYou: 0, running: 0, failed: 1, top: .init(title: "Deploy to staging", state: "failed")))),
        ("clear", .summary(WatchSummary(connected: true, needsYou: 0, running: 0, failed: 0, top: nil))),
        ("offline", .summary(WatchSummary(connected: false, needsYou: 0, running: 0, failed: 0, top: nil))),
        ("stale", .stale),
        ("unpaired", .unpaired),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(states, id: \.0) { name, state in
                    Text(name).font(.caption2).foregroundStyle(.secondary)
                    HStack {
                        ComplicationView(state: state, family: .accessoryCircular).frame(width: 50, height: 50)
                        ComplicationView(state: state, family: .accessoryInline).font(.caption2).lineLimit(1)
                    }
                    ComplicationView(state: state, family: .accessoryRectangular).frame(height: 50)
                }
            }
            .accessibilityIdentifier("complication-gallery")
        }
    }
}
#endif
