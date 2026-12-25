import SwiftUI
import WidgetKit

struct NextSessionEntry: TimelineEntry {
    let date: Date
    let session: MeetCalSharedSavedSession?
    let meet: String?
    let timeZone: String?
}

struct NextSessionProvider: TimelineProvider {
    private static let backstop: TimeInterval = 60 * 60

    func placeholder(in context: Context) -> NextSessionEntry {
        NextSessionEntry(date: Date(), session: nil, meet: nil, timeZone: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (NextSessionEntry) -> Void) {
        completion(Self.entry(WatchState.stored(), at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NextSessionEntry>) -> Void) {
        let state = WatchState.stored()
        let now = Date()
        completion(Timeline(
            entries: ([now] + state.displayChanges(after: now)).map { Self.entry(state, at: $0) },
            policy: .after(now.addingTimeInterval(Self.backstop))
        ))
    }

    private static func entry(_ state: WatchState, at date: Date) -> NextSessionEntry {
        NextSessionEntry(
            date: date,
            session: state.upcomingSessions(at: date).first,
            meet: state.selectedMeet,
            timeZone: state.snapshot?.time_zone
        )
    }
}

struct NextSessionComplicationView: View {
    let entry: NextSessionEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let session = entry.session {
            shown(session)
                .widgetURL(link(to: session))
        } else {
            empty
        }
    }

    @ViewBuilder
    private var empty: some View {
        switch family {
        case .accessoryRectangular, .accessoryInline:
            Text("No saved sessions")
        default:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "bookmark")
            }
            .accessibilityLabel("No saved sessions")
        }
    }

    @ViewBuilder
    private func shown(_ session: MeetCalSharedSavedSession) -> some View {
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("\(session.platform) • Session \(session.sessionNumber)")
                    .font(.headline)
                    .widgetAccentable()
                Text(session.weightClass)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                when(session)
                    .font(.body.monospacedDigit())
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        case .accessoryInline:
            Text("\(session.platform) \(session.sessionNumber) ") + when(session)
        case .accessoryCorner:
            Text("\(session.sessionNumber)")
                .font(.title.weight(.semibold))
                .widgetAccentable()
                .widgetLabel { Text("\(session.platform) • ") + when(session) }
                .accessibilityLabel("\(session.platform) session \(session.sessionNumber)")
        default:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Text(session.platform)
                        .font(.system(size: 10, weight: .semibold))
                        .widgetAccentable()
                    Text("\(session.sessionNumber)")
                        .font(.title3.weight(.bold))
                    when(session)
                        .font(.system(size: 10).monospacedDigit())
                        .multilineTextAlignment(.center)
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .padding(4)
            }
        }
    }

    private func when(_ session: MeetCalSharedSavedSession) -> Text {
        if let range = WatchCountdown.range(to: session.startAt, timeZone: entry.timeZone, from: entry.date) {
            return Text(timerInterval: range, countsDown: true)
        }
        let day = session.dayLabel ?? session.date
        if family == .accessoryRectangular {
            return Text([day, session.startTime].filter { !$0.isEmpty }.joined(separator: " "))
        }
        return Text(day.split(separator: ",").last.map { $0.trimmingCharacters(in: .whitespaces) } ?? day)
    }

    private func link(to session: MeetCalSharedSavedSession) -> URL {
        MeetCalDeepLinks.sessionDetails(
            id: session.id,
            meet: session.meet ?? entry.meet,
            sessionNumber: session.sessionNumber,
            platform: session.platform,
            weightClass: session.weightClass,
            startTime: session.startTime,
            weighInTime: session.weighInTime,
            date: session.date
        ) ?? MeetCalDeepLinks.saved
    }
}

@main
struct NextSessionComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NextSessionComplication", provider: NextSessionProvider()) { entry in
            NextSessionComplicationView(entry: entry)
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Next Session")
        .description("Counts down to your next saved session.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
    }
}
