use super::*;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublishedSchedule {
    pub version: Option<String>,
    pub options: BuilderOptions,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Defaults {
    pub meet: String,
    pub options: BuilderOptions,
    #[serde(default)]
    pub sport80_link: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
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
    pub suggestion: Option<BoardPlace>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sport80Changes {
    pub checked_at: Option<f64>,
    pub added: Vec<AddedEntrant>,
    #[serde(default)]
    pub added_note: String,
    #[serde(default)]
    pub withdrawn_note: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuiltGroup {
    pub platform: String,
    pub label: String,
    pub weight_classes: Vec<String>,
    pub athletes: Vec<BuiltAthlete>,
    #[serde(default)]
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
