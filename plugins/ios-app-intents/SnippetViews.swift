import SwiftUI
import AppIntents

struct SnippetChip: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text)
            .frame(minWidth: 45, minHeight: 20)
            .font(.caption)
            .padding(.horizontal, 10)
            .background(color)
            .foregroundStyle(.white)
            .cornerRadius(10)
    }
}

struct SnippetRow: Identifiable {
    let id = UUID()
    let leading: String
    let title: String
    let subtitle: String?
    let trailing: String?
    let leadingColor: Color

    init(platform: String, title: String, subtitle: String? = nil, trailing: String? = nil) {
        self.init(
            leading: platform,
            title: title,
            subtitle: subtitle,
            trailing: trailing,
            leadingColor: MeetCalPlatforms.color(platform)
        )
    }

    init(
        leading: String,
        title: String,
        subtitle: String? = nil,
        trailing: String? = nil,
        leadingColor: Color = .blue
    ) {
        self.leading = leading
        self.leadingColor = leadingColor
        self.title = title
        self.subtitle = subtitle
        self.trailing = trailing
    }
}

struct SnippetListView: View {
    nonisolated static let defaultRowLimit = 8

    let title: String
    let subtitle: String?
    let rows: [SnippetRow]
    let emptyMessage: String
    var systemImage: String = "calendar"
    var subscribeFeature: PremiumFeature? = nil
    var rowLimit = SnippetListView.defaultRowLimit

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: systemImage)
                    .foregroundStyle(.blue)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(.blue)
                        .lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(.primary.opacity(0.7))
                            .lineLimit(2)
                    }
                }
                Spacer()
            }

            Divider()

            if rows.isEmpty {
                Text(emptyMessage)
                    .font(.subheadline)
                    .foregroundStyle(.primary.opacity(0.7))
                if let subscribeFeature {
                    Button(intent: OpenPremiumFeatureIntent(feature: subscribeFeature)) {
                        Label("Subscribe", systemImage: "lock.open.fill")
                    }
                    .buttonStyle(.borderedProminent)
                }
            } else {
                ForEach(rows.prefix(rowLimit)) { row in
                    HStack(alignment: .center, spacing: 8) {
                        if !row.leading.isEmpty {
                            SnippetChip(text: row.leading, color: row.leadingColor)
                        }
                        VStack(alignment: .leading, spacing: 1) {
                            Text(row.title)
                                .font(.subheadline)
                                .bold()
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if let subtitle = row.subtitle, !subtitle.isEmpty {
                                Text(subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.primary.opacity(0.7))
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 4)
                        if let trailing = row.trailing, !trailing.isEmpty {
                            Text(trailing)
                                .font(.subheadline)
                                .bold()
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                        }
                    }
                }
            }
        }
        .padding()
    }
}
