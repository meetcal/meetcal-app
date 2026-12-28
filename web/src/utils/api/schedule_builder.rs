use super::*;
use crate::utils::error::Result;
use meetcal_wire::envelope::{NoArgs, sent_or_null};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::time::Duration;

pub(super) const BUILDER_LOAD: &str = "scheduleBuilderLoad:load";
pub(super) const BUILDER_SEARCH: &str = "scheduleBuilderLoad:search";
pub(super) const BUILDER_DEFAULTS: &str = "scheduleBuilder:defaults";
pub(super) const BUILDER_PREVIEW: &str = "scheduleBuilder:preview";
pub(super) const BUILDER_EXPORT: &str = "scheduleBuilder:exportFile";
pub(super) const BUILDER_DRAFTS: &str = "scheduleBuilder:drafts";
pub(super) const BUILDER_DRAFT: &str = "scheduleBuilder:draft";
pub(super) const BUILDER_SAVE_DRAFT: &str = "scheduleBuilder:saveDraft";
pub(super) const BUILDER_DELETE_DRAFT: &str = "scheduleBuilder:deleteDraft";
pub(super) const SCHEDULE_PUBLISH: &str = "schedulePublications:publish";
pub(super) const SCHEDULE_PUBLICATIONS: &str = "schedulePublications:publications";

pub(crate) const SPORT80_LOAD_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const SPORT80_SEARCH_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuilderDay {
    pub date: String,
    pub first_start: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Grouping {
    WeightClass,
    EntryTotal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SessionOrder {
    WomenThenMen,
    Alternate,
    WomenDayMenDay,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuilderOptions {
    pub days: Vec<BuilderDay>,
    pub session_minutes: u32,
    pub break_minutes: u32,
    pub max_athletes_per_platform: u32,
    #[serde(deserialize_with = "sent_or_null")]
    pub max_sessions_per_day: Option<u32>,
    pub platforms: Vec<String>,
    pub grouping: Grouping,
    pub separate_age_groups: bool,
    pub order: SessionOrder,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum BuilderEdit {
    MoveAthlete {
        athlete: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_session: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_platform: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurrence: Option<u32>,
        to_session: u32,
        to_platform: String,
    },
    MoveClass {
        from_session: u32,
        from_platform: String,
        weight_class: String,
        to_session: u32,
        to_platform: String,
    },
    SwapSessions {
        session: u32,
        with_session: u32,
    },
    SetSessionTime {
        session: u32,
        date: String,
        start_time: String,
    },
    AddAthlete {
        athlete: String,
        to_session: u32,
        to_platform: String,
    },
    RemoveAthlete {
        athlete: String,
        from_session: u32,
        from_platform: String,
        occurrence: u32,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ScheduleBase {
    #[default]
    Entries,
    Published,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Basis {
    pub base: ScheduleBase,
    #[serde(deserialize_with = "sent_or_null")]
    pub base_version: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Work {
    pub options: BuilderOptions,
    pub edits: Vec<BuilderEdit>,
    pub basis: Basis,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportFormat {
    Csv,
    Xlsx,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportEncoding {
    Utf8,
    Base64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportFile {
    pub file_name: String,
    pub content_type: String,
    pub encoding: ExportEncoding,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoadedMeet {
    pub meet: String,
    pub refreshed: bool,
    pub checked_at: f64,
    pub next_check_at: f64,
}

impl LoadedMeet {
    pub(crate) fn cooldown(&self) -> Option<(f64, f64)> {
        (!self.refreshed).then_some((self.checked_at, self.next_check_at))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MeetMatch {
    pub event_id: String,
    pub name: String,
    pub start_date: String,
    pub end_date: String,
    pub place: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub entries_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct MeetMatches {
    pub results: Vec<MeetMatch>,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PublishStatus {
    Live,
    Pending,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct PublishOutcome {
    pub status: PublishStatus,
    pub sessions: u32,
    pub athletes: u32,
    #[serde(deserialize_with = "sent_or_null")]
    pub version: Option<String>,
}

#[derive(Serialize)]
struct MeetArgs<'a> {
    meet: &'a str,
}

#[derive(Serialize)]
struct ScheduleArgs<'a> {
    meet: &'a str,
    options: &'a BuilderOptions,
    edits: &'a [BuilderEdit],
    base: ScheduleBase,
}

impl<'a> ScheduleArgs<'a> {
    fn new(meet: &'a str, work: &'a Work) -> Self {
        Self {
            meet,
            options: &work.options,
            edits: &work.edits,
            base: work.basis.base,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftArgs<'a> {
    #[serde(flatten)]
    schedule: ScheduleArgs<'a>,
    base_version: Option<&'a str>,
    expected_draft: Option<f64>,
}

impl<'a> DraftArgs<'a> {
    fn new(meet: &'a str, work: &'a Work, expected_draft: Option<f64>) -> Self {
        Self {
            schedule: ScheduleArgs::new(meet, work),
            base_version: work.basis.base_version.as_deref(),
            expected_draft,
        }
    }
}

async fn public_call<T: DeserializeOwned>(
    endpoint: Endpoint,
    function: &str,
    args: impl Serialize,
    timeout: Duration,
) -> Result<T> {
    let args = args_of(function, args)?;
    let response = post_within(endpoint, function, &args, None, timeout).await?;
    Ok(answered(function, response)??)
}

#[expect(
    clippy::disallowed_methods,
    reason = "a signed-in user has an allowance of their own, and a visitor needs no account"
)]
async fn sport80_call<T: DeserializeOwned>(
    function: &str,
    args: Value,
    timeout: Duration,
) -> Result<T> {
    let token = crate::auth::session_token().await;
    let response =
        post_within(Endpoint::Action, function, &args, token.as_deref(), timeout).await?;
    Ok(signed_in_answer(function, response)??)
}

pub(crate) async fn load_builder_meet(url: &str) -> Result<LoadedMeet> {
    sport80_call(BUILDER_LOAD, json!({ "url": url }), SPORT80_LOAD_TIMEOUT).await
}

pub(crate) async fn search_builder_meets(query: &str) -> Result<MeetMatches> {
    sport80_call(
        BUILDER_SEARCH,
        json!({ "query": query }),
        SPORT80_SEARCH_TIMEOUT,
    )
    .await
}

pub(crate) async fn builder_defaults(meet: &str) -> Result<Defaults> {
    public_call(
        Endpoint::Query,
        BUILDER_DEFAULTS,
        MeetArgs { meet },
        REQUEST_TIMEOUT,
    )
    .await
}

pub(crate) async fn builder_preview(meet: &str, work: &Work) -> Result<BuiltSchedule> {
    public_call(
        Endpoint::Query,
        BUILDER_PREVIEW,
        ScheduleArgs::new(meet, work),
        REQUEST_TIMEOUT,
    )
    .await
}

#[derive(Serialize)]
struct ExportArgs<'a> {
    #[serde(flatten)]
    schedule: ScheduleArgs<'a>,
    format: ExportFormat,
}

pub(crate) async fn builder_export(
    meet: &str,
    work: &Work,
    format: ExportFormat,
) -> Result<ExportFile> {
    public_call(
        Endpoint::Query,
        BUILDER_EXPORT,
        ExportArgs {
            schedule: ScheduleArgs::new(meet, work),
            format,
        },
        REQUEST_TIMEOUT,
    )
    .await
}

pub(crate) async fn builder_drafts() -> Result<Vec<DraftSummary>> {
    Ok(signed_in_call(Endpoint::Query, BUILDER_DRAFTS, NoArgs {}).await??)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadDraft<'a> {
    meet: &'a str,
    with_revision: bool,
}

pub(crate) async fn builder_draft(meet: &str) -> Result<DraftSnapshot> {
    Ok(signed_in_call(
        Endpoint::Query,
        BUILDER_DRAFT,
        ReadDraft {
            meet,
            with_revision: true,
        },
    )
    .await??)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftSaved {
    updated_at: f64,
}

pub(crate) async fn save_builder_draft(
    meet: &str,
    work: &Work,
    expected: Option<f64>,
) -> Result<Option<f64>> {
    let args = DraftArgs::new(meet, work, expected);
    match signed_in_call::<DraftSaved>(Endpoint::Mutation, BUILDER_SAVE_DRAFT, args).await? {
        Ok(saved) => Ok(Some(saved.updated_at)),
        Err(error) if error.code.as_deref() == Some("draft_changed") => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteDraft<'a> {
    meet: &'a str,
    expected_draft: f64,
}

pub(crate) async fn delete_builder_draft(draft: &DraftSummary) -> Result<()> {
    signed_in_call::<Value>(
        Endpoint::Mutation,
        BUILDER_DELETE_DRAFT,
        DeleteDraft {
            meet: &draft.meet,
            expected_draft: draft.updated_at,
        },
    )
    .await??;
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reviewed {
    pub preview_hash: String,
    pub expected_publication: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublishArgs<'a> {
    #[serde(flatten)]
    draft: DraftArgs<'a>,
    #[serde(flatten)]
    reviewed: Reviewed,
    contact_email: Option<&'a str>,
}

pub(crate) async fn publish_schedule(
    meet: &str,
    work: &Work,
    expected_draft: Option<f64>,
    reviewed: Reviewed,
    contact_email: Option<&str>,
) -> Result<PublishOutcome> {
    let args = PublishArgs {
        draft: DraftArgs::new(meet, work, expected_draft),
        reviewed,
        contact_email,
    };
    signed_in_call(Endpoint::Mutation, SCHEDULE_PUBLISH, args)
        .await?
        .map_err(over_the_daily_limit)
}

pub(crate) async fn schedule_publications(meet: &str) -> Result<Publications> {
    Ok(signed_in_call(Endpoint::Query, SCHEDULE_PUBLICATIONS, MeetArgs { meet }).await??)
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_digit(symbol: u8) -> Option<u32> {
    BASE64_ALPHABET
        .iter()
        .position(|candidate| *candidate == symbol)
        .and_then(|digit| u32::try_from(digit).ok())
}

pub(crate) fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let symbols = text
        .bytes()
        .filter(|symbol| !symbol.is_ascii_whitespace())
        .collect::<Vec<_>>();
    if symbols.len() % 4 != 0 {
        return None;
    }
    let mut bytes = Vec::with_capacity(symbols.len() / 4 * 3);
    let quads = symbols.chunks(4).count();
    for (index, quad) in symbols.chunks(4).enumerate() {
        let padding = quad
            .iter()
            .rev()
            .take_while(|symbol| **symbol == b'=')
            .count();
        if padding > 2 || (padding > 0 && index + 1 != quads) {
            return None;
        }
        let mut value = 0_u32;
        for (position, symbol) in quad.iter().enumerate() {
            let digit = if position + padding >= 4 {
                0
            } else {
                base64_digit(*symbol)?
            };
            value = (value << 6) | digit;
        }
        let [_, first, second, third] = value.to_be_bytes();
        bytes.extend([first, second, third].into_iter().take(3 - padding));
    }
    Some(bytes)
}

impl ExportFile {
    pub(crate) fn bytes(&self) -> Result<Vec<u8>> {
        match self.encoding {
            ExportEncoding::Utf8 => Ok(self.content.as_bytes().to_vec()),
            ExportEncoding::Base64 => decode_base64(&self.content)
                .ok_or_else(|| user_error(BUILDER_EXPORT, UNREADABLE_MESSAGE, "bad base64")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_call_sends_only_the_parts_of_the_work_convex_takes() {
        let work = Work {
            options: BuilderOptions {
                days: Vec::new(),
                session_minutes: 120,
                break_minutes: 0,
                max_athletes_per_platform: 15,
                max_sessions_per_day: None,
                platforms: vec!["Red".to_owned()],
                grouping: Grouping::WeightClass,
                separate_age_groups: true,
                order: SessionOrder::WomenThenMen,
            },
            edits: vec![BuilderEdit::SwapSessions {
                session: 1,
                with_session: 2,
            }],
            basis: Basis {
                base: ScheduleBase::Published,
                base_version: Some("p2".to_owned()),
            },
        };
        let options = serde_json::to_value(&work.options).unwrap();
        let edits = json!([{ "kind": "swapSessions", "session": 1, "withSession": 2 }]);
        assert_eq!(
            serde_json::to_value(ScheduleArgs::new("Turkey Cup", &work)).unwrap(),
            json!({ "meet": "Turkey Cup", "options": options, "edits": edits, "base": "published" })
        );
        assert_eq!(
            serde_json::to_value(ExportArgs {
                schedule: ScheduleArgs::new("Turkey Cup", &work),
                format: ExportFormat::Csv,
            })
            .unwrap(),
            json!({ "meet": "Turkey Cup", "options": options, "edits": edits, "base": "published", "format": "csv" })
        );
        assert_eq!(
            serde_json::to_value(DraftArgs::new("Turkey Cup", &work, None)).unwrap(),
            json!({ "meet": "Turkey Cup", "options": options, "edits": edits, "base": "published", "baseVersion": "p2", "expectedDraft": null })
        );
        assert_eq!(
            serde_json::to_value(PublishArgs {
                draft: DraftArgs::new("Turkey Cup", &work, Some(123.0)),
                reviewed: Reviewed {
                    preview_hash: "board".to_owned(),
                    expected_publication: None
                },
                contact_email: None,
            })
            .unwrap(),
            json!({ "meet": "Turkey Cup", "options": options, "edits": edits, "base": "published", "baseVersion": "p2", "expectedDraft": 123.0, "previewHash": "board", "expectedPublication": null, "contactEmail": null })
        );
    }
}
