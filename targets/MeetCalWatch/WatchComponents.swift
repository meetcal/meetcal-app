import SwiftUI

struct PlatformBadge: View {
    let platform: String

    var body: some View {
        Text(platform)
            .font(.caption2.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .foregroundStyle(.white)
            .background(MeetCalPlatforms.color(platform), in: Capsule())
            .overlay(Capsule().strokeBorder(.white.opacity(0.25), lineWidth: 0.5))
    }
}

struct WatchMessageView: View {
    let systemImage: String
    let message: String
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: systemImage)
                .font(.title3)
                .foregroundStyle(.secondary)
            Text(message)
                .font(.footnote)
                .multilineTextAlignment(.center)
            if let retry {
                Button("Try Again", action: retry)
            }
        }
        .padding(.horizontal)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct LastCopyNote: View {
    var body: some View {
        Label("Showing the last copy", systemImage: "wifi.slash")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .listRowBackground(Color.clear)
    }
}

struct SessionRow: View {
    let session: ScheduledSession
    let isWaiting: Bool
    let trailing: Trailing

    enum Trailing {
        case start(isSaved: Bool)
        case day
        case countdown(ClosedRange<Date>)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                PlatformBadge(platform: session.platform)
                Spacer(minLength: 4)
                if isWaiting {
                    Image(systemName: "iphone.badge.exclamationmark")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .accessibilityLabel("Waiting for your iPhone")
                }
                if case .start(isSaved: true) = trailing {
                    Image(systemName: "bookmark.fill")
                        .font(.caption2)
                        .foregroundStyle(.blue)
                        .accessibilityLabel("Saved")
                }
                Text("Session \(session.sessionNumber)")
                    .font(.footnote.weight(.semibold))
            }
            Text(session.weightClass)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            timeLine
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var timeLine: some View {
        switch trailing {
        case .start:
            Text(session.startTime.isEmpty ? "TBD" : session.startTime)
                .font(.footnote)
        case .day:
            Text([session.dayLabel, session.startTime].filter { !$0.isEmpty }.joined(separator: " • "))
                .font(.footnote)
        case .countdown(let range):
            Text(timerInterval: range, countsDown: true)
                .font(.title3.weight(.semibold).monospacedDigit())
                .foregroundStyle(.blue)
        }
    }
}
