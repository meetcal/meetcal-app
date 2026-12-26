use super::*;
use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublishedSchedule {
    #[serde(deserialize_with = "sent_or_null")]
    pub version: Option<String>,
    pub options: BuilderOptions,
    #[serde(deserialize_with = "sent_or_null")]
    pub source: Option<Work>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Defaults {
    pub meet: String,
    pub options: BuilderOptions,
    #[serde(deserialize_with = "sent_or_null")]
    pub sport80_link: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub version: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub published: Option<PublishedSchedule>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct BuilderWarning {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuiltAthlete {
    pub key: String,
    pub name: String,
    pub age: f64,
    pub club: String,
    pub weight_class: String,
    pub entry_total: f64,
    #[serde(default)]
    pub withdrawn: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct BoardPlace {
    pub session: u32,
    pub number: u32,
    pub platform: String,
}

impl BoardPlace {
    pub(crate) fn label(&self) -> String {
        place_label(self.number, &self.platform)
    }
}

pub(crate) fn place_label(number: u32, place: &str) -> String {
    format!("Session {number} · {place}")
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct AddedEntrant {
    pub athlete: BuiltAthlete,
    #[serde(deserialize_with = "sent_or_null")]
    pub suggestion: Option<BoardPlace>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sport80Changes {
    #[serde(deserialize_with = "sent_or_null")]
    pub checked_at: Option<f64>,
    pub added: Vec<AddedEntrant>,
    pub added_note: String,
    pub withdrawn_note: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuiltGroup {
    pub platform: String,
    pub label: String,
    pub weight_classes: Vec<String>,
    pub athletes: Vec<BuiltAthlete>,
    #[serde(deserialize_with = "sent_or_null")]
    pub own_times: Option<String>,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuiltSession {
    pub id: u32,
    pub number: u32,
    pub date: String,
    pub start_time: String,
    pub weigh_in_time: String,
    pub groups: Vec<BuiltGroup>,
    #[serde(default)]
    pub locked_platforms: Vec<String>,
}

impl BuiltSession {
    pub(crate) fn is_locked(&self) -> bool {
        !self.locked_platforms.is_empty()
    }

    pub(crate) fn is_scheduled(&self) -> bool {
        !self.start_time.is_empty() && !self.date.is_empty()
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct BuiltSchedule {
    #[serde(rename = "previewHash")]
    pub preview_hash: String,
    pub athletes: u32,
    pub sessions: Vec<BuiltSession>,
    pub warnings: Vec<BuilderWarning>,
    #[serde(default)]
    pub changes: Option<Sport80Changes>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftSummary {
    pub meet: String,
    pub updated_at: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub(crate) struct DraftSnapshot {
    #[serde(deserialize_with = "sent_or_null")]
    pub saved: Option<SavedDraft>,
    #[serde(deserialize_with = "sent_or_null")]
    pub revision: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(from = "SavedDraftAnswer")]
pub(crate) struct SavedDraft {
    pub work: Work,
    pub updated_at: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedDraftAnswer {
    options: BuilderOptions,
    edits: Vec<BuilderEdit>,
    basis: Basis,
    updated_at: f64,
}

impl From<SavedDraftAnswer> for SavedDraft {
    fn from(answer: SavedDraftAnswer) -> Self {
        let SavedDraftAnswer {
            options,
            edits,
            basis,
            updated_at,
        } = answer;
        Self {
            work: Work {
                options,
                edits,
                basis,
            },
            updated_at,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PublicationStatus {
    Pending,
    Live,
    Approved,
    Rejected,
    Superseded,
    Expired,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Publication {
    pub id: String,
    pub status: PublicationStatus,
    pub created_at: f64,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct Publications {
    pub organizer: bool,
    pub publications: Vec<Publication>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_meets_defaults_read_the_servers_answers() {
        let answers = wire::fixture("scheduleBuilder:defaults")
            .sometimes_omitting(&["fromPlatform", "fromSession", "occurrence"])
            .read_values::<Defaults>();
        let shapes = answers
            .iter()
            .map(|defaults| {
                (
                    defaults.sport80_link.is_some(),
                    defaults.version.as_deref(),
                    defaults
                        .published
                        .as_ref()
                        .map(|published| published.options.platforms.len()),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            shapes,
            [
                (true, Some("3"), Some(2)),
                (false, None, None),
                (false, Some("1"), Some(1)),
            ]
        );
        let scraped = answers
            .last()
            .and_then(|defaults| defaults.published.as_ref());
        assert!(scraped.is_some_and(|published| published.source.is_none()));
        let source = answers
            .first()
            .and_then(|defaults| defaults.published.as_ref()?.source.as_ref())
            .unwrap();
        assert_eq!(source.edits.len(), 7);
        assert_eq!(source.basis.base_version.as_deref(), Some("2"));
    }

    #[test]
    fn a_built_schedule_reads_the_servers_answers() {
        let answers = wire::fixture("scheduleBuilder:preview")
            .sometimes_omitting(&["changes", "locked", "lockedPlatforms", "withdrawn"])
            .read_values::<BuiltSchedule>();
        let [published, unpublished] = answers.as_slice() else {
            panic!("two schedules are recorded");
        };
        let [own_times, red_locked] = published.sessions.as_slice() else {
            panic!("the published schedule has two sessions");
        };
        assert_eq!(
            own_times
                .groups
                .iter()
                .map(|group| group.own_times.as_deref())
                .collect::<Vec<_>>(),
            [None, Some("Weigh-In 7:30 AM · Start 9:30 AM")]
        );
        assert!(!own_times.is_locked());
        assert_eq!(red_locked.locked_platforms, ["Red"]);
        assert!(red_locked.groups[0].locked);
        let marked = published
            .sessions
            .iter()
            .flat_map(|session| &session.groups)
            .flat_map(|group| &group.athletes)
            .filter(|athlete| athlete.withdrawn)
            .map(|athlete| athlete.name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(marked, ["Dee Builder"]);
        let changes = published.changes.as_ref().unwrap();
        assert_eq!(
            changes.added[0]
                .suggestion
                .as_ref()
                .map(BoardPlace::label)
                .as_deref(),
            Some("Session 1 · Red")
        );
        assert!(!changes.added_note.is_empty() && !changes.withdrawn_note.is_empty());
        assert!(unpublished.changes.is_none());
        assert_eq!(unpublished.sessions.len(), 2);
    }

    #[test]
    fn drafts_read_the_servers_answers() {
        let answers = wire::fixture("scheduleBuilder:draft")
            .sometimes_omitting(&["fromSession", "fromPlatform", "occurrence"])
            .read_values::<DraftSnapshot>();
        let bases = answers
            .iter()
            .map(|draft| draft.saved.as_ref().map(|draft| draft.work.basis.base))
            .collect::<Vec<_>>();
        assert_eq!(
            bases,
            [
                Some(ScheduleBase::Published),
                Some(ScheduleBase::Entries),
                None
            ]
        );
        let listed = wire::fixture("scheduleBuilder:drafts").read_values::<Vec<DraftSummary>>();
        assert_eq!(listed[0].len(), 2);
    }

    #[test]
    fn publishing_reads_the_servers_answers() {
        let listed =
            wire::fixture("schedulePublications:publications").read_values::<Publications>();
        let statuses = listed
            .iter()
            .map(|answer| {
                let statuses = answer.publications.iter().map(|one| one.status);
                (answer.organizer, statuses.collect::<Vec<_>>())
            })
            .collect::<Vec<_>>();
        assert_eq!(
            statuses,
            [
                (
                    false,
                    vec![PublicationStatus::Pending, PublicationStatus::Live]
                ),
                (true, Vec::new())
            ]
        );
        let published =
            wire::fixture("schedulePublications:publish").read_values::<PublishOutcome>();
        let outcomes = published
            .iter()
            .map(|outcome| (outcome.status, outcome.version.as_deref()))
            .collect::<Vec<_>>();
        assert_eq!(
            outcomes,
            [
                (PublishStatus::Pending, Some("3")),
                (PublishStatus::Live, Some("1"))
            ]
        );
    }

    #[test]
    fn exported_files_read_the_servers_answers() {
        let files = wire::fixture("scheduleBuilder:exportFile").read_values::<ExportFile>();
        let starts = files
            .iter()
            .map(|file| {
                file.bytes()
                    .unwrap()
                    .into_iter()
                    .take(3)
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        assert_eq!(starts, [b"\xEF\xBB\xBF".to_vec(), b"PK\x03".to_vec()]);
    }

    #[test]
    fn the_publication_statuses_are_the_servers() {
        let server = include_str!("../../../../convex/lib/schedulePublishing.ts");
        let union = server
            .split_once("export type PublicationStatus = ")
            .and_then(|(_, rest)| rest.split_once(';'))
            .unwrap()
            .0;
        let read = union
            .split('|')
            .map(|status| {
                let status = status.trim().trim_matches('\'');
                serde_json::from_value::<PublicationStatus>(status.into()).unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(
            read,
            [
                PublicationStatus::Pending,
                PublicationStatus::Live,
                PublicationStatus::Approved,
                PublicationStatus::Rejected,
                PublicationStatus::Superseded,
                PublicationStatus::Expired,
            ]
        );
    }

    #[test]
    fn a_status_newer_than_this_site_leaves_the_rest_of_the_list_readable() {
        let publications: Publications = serde_json::from_value(serde_json::json!({
            "organizer": true,
            "publications": [
                { "id": "p1", "status": "withdrawn", "createdAt": 1 },
                { "id": "p2", "status": "live", "createdAt": 2 }
            ]
        }))
        .unwrap();
        let statuses = publications
            .publications
            .iter()
            .map(|publication| publication.status)
            .collect::<Vec<_>>();
        assert_eq!(
            statuses,
            [PublicationStatus::Unknown, PublicationStatus::Live]
        );
    }
}
