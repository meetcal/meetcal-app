import SwiftUI

struct SessionDetailView: View {
    private enum Phase {
        case loading
        case failed
        case shown(WatchAnswer<[APIAthlete]>)
    }

    let session: ScheduledSession
    @EnvironmentObject private var store: WatchStore
    @State private var phase = Phase.loading

    var body: some View {
        List {
            Section {
                facts
                saveControl
            }
            Section("Athletes") {
                athletes
            }
        }
        .navigationTitle("Session \(session.sessionNumber)")
        .task { await load() }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 6) {
            PlatformBadge(platform: session.platform)
            Text(session.weightClass)
                .font(.footnote.weight(.semibold))
            Text(session.dayLabel)
                .font(.caption)
            if let weighInTime = session.weighInTime, !weighInTime.isEmpty {
                LabeledContent("Weigh-in", value: weighInTime)
                    .font(.caption)
            }
            LabeledContent("Start", value: session.startLabel)
                .font(.caption)
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder
    private var saveControl: some View {
        if store.state.userID == nil {
            Text("Sign in on your iPhone to save sessions.")
                .font(.caption)
                .foregroundStyle(.secondary)
        } else {
            Button(store.state.isSaved(session.key) ? "Unsave Session" : "Save Session") {
                store.toggle(session)
            }
            if store.state.isWaiting(session.key) {
                Label("Open MeetCal on your iPhone to finish", systemImage: "iphone")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private var athletes: some View {
        switch phase {
        case .loading:
            ProgressView()
        case .failed:
            Text("Could not load the athletes.")
                .font(.footnote)
            Button("Try Again") {
                Task { await load() }
            }
        case .shown(let answer) where answer.value.isEmpty:
            Text("No athletes listed yet")
                .font(.footnote)
        case .shown(let answer):
            if answer.isLastCopy { LastCopyNote() }
            ForEach(answer.value, id: \.self) { athlete in
                AthleteRow(athlete: athlete)
            }
        }
    }

    private func load() async {
        do {
            phase = .shown(try await WatchAnswers.athletes(of: session))
        } catch is CancellationError {
            return
        } catch {
            phase = .failed
        }
    }
}

struct AthleteRow: View {
    let athlete: APIAthlete

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(athlete.name)
                .font(.footnote.weight(.semibold))
            if let club = athlete.club, !club.isEmpty {
                Text(club)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if let entryTotal = athlete.entry_total, entryTotal > 0 {
                Text("Entry Total \(entryTotal)kg")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
