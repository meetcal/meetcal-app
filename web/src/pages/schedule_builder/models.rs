use crate::utils::api::{
    Basis, BuilderDay, BuilderEdit, BuilderOptions, Grouping, MeetMatch, ScheduleBase, SessionOrder,
};
use serde::{Deserialize, Serialize};

pub(crate) const MAX_BUILDER_DAYS: usize = 7;
pub(crate) const MAX_BUILDER_PLATFORMS: usize = 6;
pub(crate) const MAX_PLATFORM_NAME_LENGTH: usize = 30;
pub(crate) const MAX_BUILDER_EDITS: usize = 500;
pub(crate) const MINUTES_PER_DAY: u32 = 24 * 60;
pub(crate) const WEIGH_IN_MINUTES: u32 = 120;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Limit {
    pub field: &'static str,
    pub label: &'static str,
    pub min: u32,
    pub max: u32,
}

pub(crate) const SESSION_MINUTES: Limit = Limit {
    field: "sessionMinutes",
    label: "Session length",
    min: 15,
    max: 480,
};
pub(crate) const BREAK_MINUTES: Limit = Limit {
    field: "breakMinutes",
    label: "Break between sessions",
    min: 0,
    max: 240,
};
pub(crate) const MAX_ATHLETES_PER_PLATFORM: Limit = Limit {
    field: "maxAthletesPerPlatform",
    label: "Max athletes per platform",
    min: 1,
    max: 60,
};
pub(crate) const MAX_SESSIONS_PER_DAY: Limit = Limit {
    field: "maxSessionsPerDay",
    label: "Max sessions per day",
    min: 1,
    max: 30,
};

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

impl Defaults {
    pub(crate) fn fits(&self, basis: &Basis) -> bool {
        match &self.published {
            Some(published) => basis.base_version == published.version,
            None => basis.base == ScheduleBase::Entries,
        }
    }

    pub(crate) fn publish(&mut self, live: &Work) {
        self.version.clone_from(&live.basis.base_version);
        self.published = Some(PublishedSchedule {
            version: live.basis.base_version.clone(),
            options: live.options.clone(),
        });
    }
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
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedDraft {
    pub options: BuilderOptions,
    pub edits: Vec<BuilderEdit>,
    pub basis: Basis,
    pub updated_at: f64,
}

impl SavedDraft {
    pub(crate) fn work(&self) -> Work {
        Work {
            options: self.options.clone(),
            edits: self.edits.clone(),
            basis: self.basis.clone(),
        }
    }

    pub(crate) fn baseline(&self) -> Baseline {
        Baseline {
            work: Some(self.work()),
            draft_updated_at: Some(self.updated_at),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Publication {
    pub id: String,
    pub status: String,
    pub created_at: f64,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct Publications {
    pub organizer: bool,
    pub publications: Vec<Publication>,
}

pub(crate) fn is_sport80_link(text: &str) -> bool {
    let text = text.trim().to_ascii_lowercase();
    text.starts_with("http://") || text.starts_with("https://") || text.contains("sport80.com/")
}

pub(crate) fn match_details(found: &MeetMatch) -> String {
    use crate::pages::comp_data::format::format_us_date;
    let dates = match (found.start_date.as_str(), found.end_date.as_str()) {
        ("", _) => String::new(),
        (start, end) if end.is_empty() || end == start => format_us_date(start),
        (start, end) => format!("{} – {}", format_us_date(start), format_us_date(end)),
    };
    [dates, found.place.clone()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(crate) fn unbuilt_message(kept_edits: usize, message: &str) -> String {
    if kept_edits == 0 {
        format!("This schedule couldn’t be built: {message}")
    } else {
        format!("This schedule couldn’t be built, so your edits are kept: {message}")
    }
}

pub(crate) fn publication_status_label(status: &str) -> &'static str {
    match status {
        "pending" => "In Review",
        "live" => "Live",
        "approved" => "Approved",
        "rejected" => "Rejected",
        "superseded" => "Replaced",
        "expired" => "Expired",
        _ => "Unknown",
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Work {
    pub options: BuilderOptions,
    pub edits: Vec<BuilderEdit>,
    pub basis: Basis,
}

impl Work {
    pub(crate) fn matches(&self, other: &Work) -> bool {
        let both_from_entries =
            self.basis.base == ScheduleBase::Entries && other.basis.base == ScheduleBase::Entries;
        self.options == other.options
            && self.edits == other.edits
            && (both_from_entries || self.basis == other.basis)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Baseline {
    pub work: Option<Work>,
    pub draft_updated_at: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalWork {
    pub options: BuilderOptions,
    pub edits: Vec<BuilderEdit>,
    #[serde(default)]
    pub basis: Basis,
    pub saved_at: f64,
    #[serde(default)]
    pub draft_updated_at: Option<f64>,
    #[serde(default = "unsaved_until_known")]
    pub unsaved: bool,
}

fn unsaved_until_known() -> bool {
    true
}

impl LocalWork {
    pub(crate) fn new(work: Work, baseline: &Baseline, saved_at: f64) -> Self {
        let unsaved = !baseline
            .work
            .as_ref()
            .is_some_and(|baseline| baseline.matches(&work));
        Self {
            options: work.options,
            edits: work.edits,
            basis: work.basis,
            saved_at,
            draft_updated_at: baseline.draft_updated_at,
            unsaved,
        }
    }

    pub(crate) fn work(&self) -> Work {
        Work {
            options: self.options.clone(),
            edits: self.edits.clone(),
            basis: self.basis.clone(),
        }
    }

    fn baseline(&self) -> Baseline {
        Baseline {
            work: (!self.unsaved).then(|| self.work()),
            draft_updated_at: self.draft_updated_at,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Newer {
    Draft,
    Browser,
    Unclear,
}

pub(crate) fn newer_of(defaults: &Defaults, draft: &SavedDraft, local: &LocalWork) -> Newer {
    if local.work().matches(&draft.work()) {
        return Newer::Draft;
    }
    let local_fits = defaults.fits(&local.basis);
    if local_fits != defaults.fits(&draft.basis) {
        return if local_fits {
            Newer::Browser
        } else {
            Newer::Draft
        };
    }
    if !local.unsaved {
        return Newer::Draft;
    }
    if local.draft_updated_at == Some(draft.updated_at) {
        return Newer::Browser;
    }
    if local_fits {
        Newer::Unclear
    } else {
        Newer::Draft
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Start {
    pub options: BuilderOptions,
    pub edits: Vec<BuilderEdit>,
    pub basis: Basis,
    pub built: bool,
    pub notice: Option<&'static str>,
    pub baseline: Baseline,
}

pub(crate) const STALE_WORK_NOTICE: &str = "Your saved schedule was made before this meet’s schedule last changed, so the builder opens on the schedule as it is now.";
pub(crate) const UNPUBLISHED_WORK_NOTICE: &str = "Your saved schedule was made on a published schedule that’s no longer on MeetCal, so the builder starts from the meet’s entries.";

pub(crate) const NEWER_DRAFT_NOTICE: &str = "A newer version of this meet’s schedule was published, so your saved draft made on it was opened instead of the changes you made here.";
pub(crate) const UNPUBLISHED_CHANGES_NOTICE: &str = "The changes you made here were on a published schedule that’s no longer on MeetCal, so your saved draft was opened instead.";
pub(crate) const DRAFT_WAITS_NOTICE: &str = "Your saved draft can’t be opened or replaced until you build the options you changed, or change them back.";

pub(crate) fn published_basis(published: &PublishedSchedule) -> Basis {
    Basis {
        base: ScheduleBase::Published,
        base_version: published.version.clone(),
    }
}

pub(crate) fn starting_point(
    defaults: &Defaults,
    draft: Option<SavedDraft>,
    local: Option<LocalWork>,
) -> Start {
    let replaces_unsaved_work = draft
        .as_ref()
        .zip(local.as_ref())
        .is_some_and(|(draft, local)| {
            local.unsaved && !defaults.fits(&local.basis) && !local.work().matches(&draft.work())
        });
    let newest = match (draft, local) {
        (Some(draft), Some(local)) if newer_of(defaults, &draft, &local) != Newer::Draft => {
            let edits_that_draft =
                local.unsaved && local.draft_updated_at == Some(draft.updated_at);
            let baseline = if edits_that_draft {
                draft.baseline()
            } else {
                local.baseline()
            };
            Some((local.work(), baseline))
        }
        (Some(draft), _) => Some((draft.work(), draft.baseline())),
        (None, Some(local)) => Some((local.work(), local.baseline())),
        (None, None) => None,
    };
    let entries_now = Basis {
        base: ScheduleBase::Entries,
        base_version: defaults.version.clone(),
    };
    let fits = newest
        .as_ref()
        .is_some_and(|(work, _)| defaults.fits(&work.basis));
    let notice = match (&newest, &defaults.published) {
        (_, Some(_)) if fits => replaces_unsaved_work.then_some(NEWER_DRAFT_NOTICE),
        (_, None) if fits => replaces_unsaved_work.then_some(UNPUBLISHED_CHANGES_NOTICE),
        (Some(_), Some(_)) => Some(STALE_WORK_NOTICE),
        (Some(_), None) => Some(UNPUBLISHED_WORK_NOTICE),
        (None, _) => None,
    };
    let draft_updated_at = newest
        .as_ref()
        .and_then(|(_, baseline)| baseline.draft_updated_at);
    match (newest, defaults.published.as_ref()) {
        (Some((work, baseline)), published) if fits => Start {
            options: work.options,
            edits: work.edits,
            basis: if published.is_some() {
                work.basis
            } else {
                entries_now
            },
            built: true,
            notice,
            baseline,
        },
        (_, Some(published)) => {
            let work = Work {
                options: published.options.clone(),
                edits: Vec::new(),
                basis: published_basis(published),
            };
            Start {
                options: work.options.clone(),
                edits: Vec::new(),
                basis: work.basis.clone(),
                built: true,
                notice,
                baseline: Baseline {
                    work: Some(work),
                    draft_updated_at,
                },
            }
        }
        (_, None) => Start {
            options: defaults.options.clone(),
            edits: Vec::new(),
            basis: entries_now,
            built: false,
            notice,
            baseline: Baseline {
                work: None,
                draft_updated_at,
            },
        },
    }
}

pub(crate) fn keep_which_message(draft_saved: &str) -> String {
    format!(
        "You saved a draft of this meet on {draft_saved}, and this browser has a schedule that isn’t in it. Opening the draft discards this browser’s schedule. Keeping this one replaces the draft when you save."
    )
}

pub(crate) fn delete_unsaved_message(meet: &str) -> String {
    format!(
        "This browser has edits to {meet} that aren’t in the saved schedule. Deleting the schedule discards them too."
    )
}

pub(crate) fn has_unbuilt_changes(
    form: &OptionsForm,
    meet_days: &[BuilderDay],
    shown: &BuilderOptions,
) -> bool {
    *form != form_of(meet_days, shown) && checked_options(form).as_ref() != Ok(shown)
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FormDay {
    pub date: String,
    pub included: bool,
    pub first_start: String,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct OptionsForm {
    pub days: Vec<FormDay>,
    pub session_minutes: String,
    pub break_minutes: String,
    pub max_athletes_per_platform: String,
    pub max_sessions_per_day: String,
    pub platforms: Vec<String>,
    pub grouping: Grouping,
    pub separate_age_groups: bool,
    pub order: SessionOrder,
}

pub(crate) fn form_of(meet_days: &[BuilderDay], options: &BuilderOptions) -> OptionsForm {
    let mut days = meet_days
        .iter()
        .map(|day| {
            let chosen = options.days.iter().find(|chosen| chosen.date == day.date);
            FormDay {
                date: day.date.clone(),
                included: chosen.is_some(),
                first_start: chosen.unwrap_or(day).first_start.clone(),
            }
        })
        .collect::<Vec<_>>();
    for chosen in &options.days {
        if !days.iter().any(|day| day.date == chosen.date) {
            days.push(FormDay {
                date: chosen.date.clone(),
                included: true,
                first_start: chosen.first_start.clone(),
            });
        }
    }
    days.sort_by(|a, b| a.date.cmp(&b.date));
    OptionsForm {
        days,
        session_minutes: options.session_minutes.to_string(),
        break_minutes: options.break_minutes.to_string(),
        max_athletes_per_platform: options.max_athletes_per_platform.to_string(),
        max_sessions_per_day: options
            .max_sessions_per_day
            .map(|max| max.to_string())
            .unwrap_or_default(),
        platforms: options.platforms.clone(),
        grouping: options.grouping,
        separate_age_groups: options.separate_age_groups,
        order: options.order,
    }
}

fn whole_number(text: &str, limit: Limit) -> Result<u32, String> {
    text.trim()
        .parse::<u32>()
        .ok()
        .filter(|value| (limit.min..=limit.max).contains(value))
        .ok_or_else(|| {
            format!(
                "{} must be a whole number from {} to {}.",
                limit.label, limit.min, limit.max
            )
        })
}

pub(crate) fn minutes_of_clock(text: &str) -> Option<u32> {
    let (hours, minutes) = text.split_once(':')?;
    let all_digits = |part: &str| part.chars().all(|c| c.is_ascii_digit());
    if !(1..=2).contains(&hours.len())
        || minutes.len() != 2
        || !all_digits(hours)
        || !all_digits(minutes)
    {
        return None;
    }
    let hours = hours.parse::<u32>().ok().filter(|hours| *hours <= 23)?;
    let minutes = minutes
        .parse::<u32>()
        .ok()
        .filter(|minutes| *minutes <= 59)?;
    Some(hours * 60 + minutes)
}

pub(crate) fn is_clock(text: &str) -> bool {
    minutes_of_clock(text).is_some()
}

pub(crate) fn checked_options(form: &OptionsForm) -> Result<BuilderOptions, String> {
    use crate::pages::comp_data::format::format_us_date;
    let mut days = Vec::new();
    for day in form.days.iter().filter(|day| day.included) {
        let first_start = day.first_start.trim();
        if !is_clock(first_start) {
            return Err(format!(
                "Enter a first start time for {}.",
                format_us_date(&day.date)
            ));
        }
        days.push(BuilderDay {
            date: day.date.clone(),
            first_start: first_start.to_owned(),
        });
    }
    if days.is_empty() {
        return Err("Choose at least one meet day.".to_owned());
    }
    if days.len() > MAX_BUILDER_DAYS {
        return Err(format!("Choose at most {MAX_BUILDER_DAYS} meet days."));
    }
    let session_minutes = whole_number(&form.session_minutes, SESSION_MINUTES)?;
    let break_minutes = whole_number(&form.break_minutes, BREAK_MINUTES)?;
    let max_athletes_per_platform =
        whole_number(&form.max_athletes_per_platform, MAX_ATHLETES_PER_PLATFORM)?;
    let max_sessions_per_day = if form.max_sessions_per_day.trim().is_empty() {
        None
    } else {
        Some(whole_number(
            &form.max_sessions_per_day,
            MAX_SESSIONS_PER_DAY,
        )?)
    };
    for day in &days {
        let start = minutes_of_clock(&day.first_start).unwrap_or_default();
        if start < WEIGH_IN_MINUTES {
            return Err(format!(
                "The first start on {} leaves no time for its weigh-in {} hours before.",
                format_us_date(&day.date),
                WEIGH_IN_MINUTES / 60
            ));
        }
        if start + session_minutes > MINUTES_PER_DAY {
            return Err(format!(
                "The first session on {} would end after midnight.",
                format_us_date(&day.date)
            ));
        }
    }
    let platforms = form
        .platforms
        .iter()
        .map(|name| name.trim().to_owned())
        .collect::<Vec<_>>();
    if platforms.is_empty() || platforms.len() > MAX_BUILDER_PLATFORMS {
        return Err(format!("Use 1 to {MAX_BUILDER_PLATFORMS} platforms."));
    }
    if platforms.iter().any(String::is_empty) {
        return Err("Name every platform.".to_owned());
    }
    if platforms
        .iter()
        .any(|name| name.chars().count() > MAX_PLATFORM_NAME_LENGTH)
    {
        return Err(format!(
            "Platform names must be {MAX_PLATFORM_NAME_LENGTH} characters or fewer."
        ));
    }
    let mut seen = Vec::<String>::new();
    for name in &platforms {
        let folded = name.to_lowercase();
        if seen.contains(&folded) {
            return Err(format!("Two platforms are named {name}."));
        }
        seen.push(folded);
    }
    Ok(BuilderOptions {
        days,
        session_minutes,
        break_minutes,
        max_athletes_per_platform,
        max_sessions_per_day,
        platforms,
        grouping: form.grouping,
        separate_age_groups: form.separate_age_groups,
        order: form.order,
    })
}

pub(crate) fn new_platform_name(platforms: &[String]) -> String {
    (platforms.len() + 1..)
        .map(|number| format!("Platform {number}"))
        .find(|name| {
            !platforms
                .iter()
                .any(|taken| taken.trim().eq_ignore_ascii_case(name))
        })
        .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MoveTarget {
    pub session: u32,
    pub platform: String,
    pub label: String,
}

pub(crate) fn place_targets(sessions: &[BuiltSession], platforms: &[String]) -> Vec<MoveTarget> {
    sessions
        .iter()
        .flat_map(|session| {
            platforms
                .iter()
                .filter(move |platform| !session.locked_platforms.contains(platform))
                .map(move |platform| MoveTarget {
                    session: session.id,
                    platform: platform.clone(),
                    label: place_label(session.number, platform),
                })
        })
        .collect()
}

pub(crate) fn move_targets(
    sessions: &[BuiltSession],
    platforms: &[String],
    from_session: u32,
    from_platform: &str,
) -> Vec<MoveTarget> {
    place_targets(sessions, platforms)
        .into_iter()
        .filter(|target| target.session != from_session || target.platform != from_platform)
        .collect()
}

pub(crate) fn rebuild_warning(published: bool, edits: usize) -> String {
    let your_edits = if edits == 1 {
        "your edit".to_owned()
    } else {
        format!("your {edits} edits")
    };
    match (published, edits) {
        (true, 0) => REBUILD_PUBLISHED.to_owned(),
        (true, _) => format!("{REBUILD_PUBLISHED} It also discards {your_edits}."),
        (false, _) => format!("Building again discards {your_edits}."),
    }
}

const REBUILD_PUBLISHED: &str = "Rebuilding from scratch regroups the start list, with Sport80’s new lifters added and the lifters it no longer lists taken off, and replaces the published sessions when you publish.";

pub(crate) fn cooldown_note(checked_at: &str, next_check_at: &str) -> String {
    format!(
        "Sport80 was checked at {checked_at}, a few minutes ago. Check again after {next_check_at}."
    )
}

pub(crate) fn session_when(session: &BuiltSession) -> String {
    use crate::pages::comp_data::format::{format_us_date, format_us_time};
    if session.is_scheduled() {
        format!(
            "{} · {}",
            format_us_date(&session.date),
            format_us_time(&session.start_time)
        )
    } else {
        "No Time".to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_load_and_anything_else_searches_by_name() {
        for link in [
            "https://usaweightlifting.sport80.com/public/events/15084",
            " HTTPS://usaweightlifting.sport80.com/public/wizard/e/15084 ",
            "usaweightlifting.sport80.com/public/events/15084/entries/21962",
            "https://example.com/meet",
        ] {
            assert!(is_sport80_link(link), "{link}");
        }
        for name in ["Turkey Cup", "  ", "", "sport80", "Https Open"] {
            assert!(!is_sport80_link(name), "{name}");
        }
    }

    #[test]
    fn a_match_reads_its_dates_and_place() {
        let found = MeetMatch {
            event_id: "15084".to_owned(),
            name: "Turkey Cup".to_owned(),
            start_date: "2026-11-21".to_owned(),
            end_date: "2026-11-21".to_owned(),
            place: "Saint Joseph, Missouri".to_owned(),
            entries_url: None,
        };
        assert_eq!(
            match_details(&found),
            "November 21, 2026 · Saint Joseph, Missouri"
        );
        let two_days = MeetMatch {
            end_date: "2026-11-22".to_owned(),
            place: String::new(),
            ..found.clone()
        };
        assert_eq!(
            match_details(&two_days),
            "November 21, 2026 – November 22, 2026"
        );
        let undated = MeetMatch {
            start_date: String::new(),
            end_date: String::new(),
            ..found
        };
        assert_eq!(match_details(&undated), "Saint Joseph, Missouri");
    }

    #[test]
    fn a_refused_build_says_the_edits_are_kept_only_when_there_were_some() {
        assert_eq!(
            unbuilt_message(0, "too late"),
            "This schedule couldn’t be built: too late"
        );
        assert_eq!(
            unbuilt_message(2, "too late"),
            "This schedule couldn’t be built, so your edits are kept: too late"
        );
    }

    fn options() -> BuilderOptions {
        BuilderOptions {
            days: vec![
                BuilderDay {
                    date: "2026-11-14".to_owned(),
                    first_start: "09:00".to_owned(),
                },
                BuilderDay {
                    date: "2026-11-15".to_owned(),
                    first_start: "09:00".to_owned(),
                },
            ],
            session_minutes: 120,
            break_minutes: 0,
            max_athletes_per_platform: 15,
            max_sessions_per_day: None,
            platforms: vec!["Red".to_owned()],
            grouping: Grouping::WeightClass,
            separate_age_groups: true,
            order: SessionOrder::WomenThenMen,
        }
    }

    #[test]
    fn the_limits_are_the_servers() {
        let server = include_str!("../../../../convex/lib/scheduleBuilderOptions.ts");
        for limit in [
            SESSION_MINUTES,
            BREAK_MINUTES,
            MAX_ATHLETES_PER_PLATFORM,
            MAX_SESSIONS_PER_DAY,
        ] {
            let written = format!(
                "{}: {{ min: {}, max: {} }}",
                limit.field, limit.min, limit.max
            );
            assert!(server.contains(&written), "{} differs", limit.field);
        }
        for (name, value) in [
            ("MAX_BUILDER_DAYS", MAX_BUILDER_DAYS),
            ("MAX_BUILDER_PLATFORMS", MAX_BUILDER_PLATFORMS),
            ("MAX_PLATFORM_NAME_LENGTH", MAX_PLATFORM_NAME_LENGTH),
            ("MAX_BUILDER_EDITS", MAX_BUILDER_EDITS),
        ] {
            assert!(
                server.contains(&format!("export const {name} = {value};")),
                "{name} differs"
            );
        }
        assert!(server.contains("export const MINUTES_PER_DAY = 24 * 60;"));
        assert!(server.contains("export const WEIGH_IN_MINUTES = 120;"));
    }

    #[test]
    fn a_form_made_from_options_gives_the_same_options_back() {
        let options = options();
        assert_eq!(
            checked_options(&form_of(&options.days, &options)),
            Ok(options)
        );
    }

    #[test]
    fn the_form_lists_every_meet_day_and_marks_the_chosen_ones() {
        let meet_days = options().days;
        let mut chosen = options();
        chosen.days = vec![BuilderDay {
            date: "2026-11-15".to_owned(),
            first_start: "08:30".to_owned(),
        }];
        let form = form_of(&meet_days, &chosen);
        assert_eq!(
            form.days,
            vec![
                FormDay {
                    date: "2026-11-14".to_owned(),
                    included: false,
                    first_start: "09:00".to_owned()
                },
                FormDay {
                    date: "2026-11-15".to_owned(),
                    included: true,
                    first_start: "08:30".to_owned()
                },
            ]
        );
        assert_eq!(checked_options(&form).map(|o| o.days), Ok(chosen.days));
    }

    #[test]
    fn numbers_must_be_whole_and_within_the_limits() {
        let base = form_of(&options().days, &options());
        let mut form = base.clone();
        form.session_minutes = "10".to_owned();
        assert_eq!(
            checked_options(&form),
            Err("Session length must be a whole number from 15 to 480.".to_owned())
        );
        form = base.clone();
        form.max_athletes_per_platform = "7.5".to_owned();
        assert_eq!(
            checked_options(&form),
            Err("Max athletes per platform must be a whole number from 1 to 60.".to_owned())
        );
        form = base.clone();
        form.max_sessions_per_day = " 4 ".to_owned();
        assert_eq!(
            checked_options(&form).map(|o| o.max_sessions_per_day),
            Ok(Some(4))
        );
        form.max_sessions_per_day = "0".to_owned();
        assert!(checked_options(&form).is_err());
    }

    #[test]
    fn days_need_one_chosen_with_a_start_time() {
        let mut form = form_of(&options().days, &options());
        for day in &mut form.days {
            day.included = false;
        }
        assert_eq!(
            checked_options(&form),
            Err("Choose at least one meet day.".to_owned())
        );
        let mut form = form_of(&options().days, &options());
        if let Some(day) = form.days.first_mut() {
            day.first_start = String::new();
        }
        assert_eq!(
            checked_options(&form),
            Err("Enter a first start time for November 14, 2026.".to_owned())
        );
        assert!(is_clock("7:05"));
        assert!(!is_clock("24:00"));
        assert!(!is_clock("09:00:00"));
        assert!(!is_clock("+9:00"));
    }

    #[test]
    fn each_first_start_leaves_room_for_its_weigh_in_and_ends_by_midnight() {
        let mut form = form_of(&options().days, &options());
        if let Some(day) = form.days.get_mut(1) {
            day.first_start = "01:59".to_owned();
        }
        assert_eq!(
            checked_options(&form),
            Err(
                "The first start on November 15, 2026 leaves no time for its weigh-in 2 hours before."
                    .to_owned()
            )
        );
        if let Some(day) = form.days.get_mut(1) {
            day.first_start = "02:00".to_owned();
        }
        assert!(checked_options(&form).is_ok());
        if let Some(day) = form.days.first_mut() {
            day.first_start = "22:01".to_owned();
        }
        assert_eq!(
            checked_options(&form),
            Err("The first session on November 14, 2026 would end after midnight.".to_owned())
        );
        if let Some(day) = form.days.first_mut() {
            day.first_start = "22:00".to_owned();
        }
        assert!(checked_options(&form).is_ok());
        assert_eq!(minutes_of_clock("7:05"), Some(425));
        assert_eq!(minutes_of_clock("23:59"), Some(1439));
    }

    #[test]
    fn platforms_are_trimmed_named_and_distinct() {
        let mut form = form_of(&options().days, &options());
        form.platforms = vec![" Red ".to_owned(), "Blue".to_owned()];
        assert_eq!(
            checked_options(&form).map(|o| o.platforms),
            Ok(vec!["Red".to_owned(), "Blue".to_owned()])
        );
        form.platforms = vec!["Red".to_owned(), "red".to_owned()];
        assert_eq!(
            checked_options(&form),
            Err("Two platforms are named red.".to_owned())
        );
        form.platforms = vec!["  ".to_owned()];
        assert_eq!(
            checked_options(&form),
            Err("Name every platform.".to_owned())
        );
        form.platforms = vec!["x".repeat(31)];
        assert!(checked_options(&form).is_err());
        form.platforms = Vec::new();
        assert_eq!(
            checked_options(&form),
            Err("Use 1 to 6 platforms.".to_owned())
        );
    }

    #[test]
    fn work_saved_with_a_weigh_in_option_still_opens_and_sends_without_it() {
        let saved: LocalWork = serde_json::from_value(serde_json::json!({
            "options": {
                "days": [{ "date": "2026-11-14", "firstStart": "09:00" }],
                "sessionMinutes": 120, "breakMinutes": 0, "weighInMinutes": 90,
                "maxAthletesPerPlatform": 15, "maxSessionsPerDay": null, "platforms": ["Red"],
                "grouping": "weightClass", "separateAgeGroups": true, "order": "womenThenMen"
            },
            "edits": [],
            "savedAt": 1
        }))
        .unwrap();
        let sent = serde_json::to_value(&saved.options).unwrap();
        assert_eq!(sent.get("weighInMinutes"), None);
        assert_eq!(sent.get("sessionMinutes"), Some(&serde_json::json!(120)));
    }

    #[test]
    fn new_platforms_get_a_free_name() {
        assert_eq!(new_platform_name(&["Red".to_owned()]), "Platform 2");
        assert_eq!(
            new_platform_name(&["Red".to_owned(), "platform 3".to_owned()]),
            "Platform 4"
        );
    }

    fn meet_defaults(published: Option<PublishedSchedule>) -> Defaults {
        Defaults {
            meet: "Turkey Cup".to_owned(),
            options: options(),
            sport80_link: None,
            version: published
                .as_ref()
                .and_then(|published| published.version.clone()),
            published,
        }
    }

    fn entries_basis() -> Basis {
        Basis::default()
    }

    fn published_on(version: &str) -> Basis {
        Basis {
            base: ScheduleBase::Published,
            base_version: Some(version.to_owned()),
        }
    }

    fn lasting(session_minutes: u32) -> Work {
        let mut options = options();
        options.session_minutes = session_minutes;
        Work {
            options,
            edits: Vec::new(),
            basis: entries_basis(),
        }
    }

    fn draft_of(work: Work, updated_at: f64) -> SavedDraft {
        SavedDraft {
            options: work.options,
            edits: work.edits,
            basis: work.basis,
            updated_at,
        }
    }

    const DEVICE_CLOCK_FAR_BEHIND: f64 = 1.0;
    const DEVICE_CLOCK_FAR_AHEAD: f64 = 9_000.0;

    #[test]
    fn the_drafts_version_decides_which_work_is_newer_whatever_the_device_clock_says() {
        let defaults = meet_defaults(None);
        let opened = draft_of(lasting(90), 100.0);
        let saved_elsewhere = draft_of(lasting(60), 200.0);
        for clock in [DEVICE_CLOCK_FAR_BEHIND, DEVICE_CLOCK_FAR_AHEAD] {
            let untouched = LocalWork::new(lasting(90), &opened.baseline(), clock);
            assert!(!untouched.unsaved);
            assert_eq!(newer_of(&defaults, &opened, &untouched), Newer::Draft);
            assert_eq!(
                newer_of(&defaults, &saved_elsewhere, &untouched),
                Newer::Draft
            );
            let edited = LocalWork::new(lasting(100), &opened.baseline(), clock);
            assert!(edited.unsaved);
            assert_eq!(newer_of(&defaults, &opened, &edited), Newer::Browser);
            assert_eq!(
                newer_of(&defaults, &saved_elsewhere, &edited),
                Newer::Unclear
            );
            let never_saved = LocalWork::new(lasting(100), &Baseline::default(), clock);
            assert_eq!(newer_of(&defaults, &opened, &never_saved), Newer::Unclear);
            assert_eq!(
                newer_of(&defaults, &draft_of(lasting(100), 200.0), &never_saved),
                Newer::Draft
            );
        }
    }

    #[test]
    fn work_that_no_longer_fits_the_meet_is_not_worth_asking_about() {
        let defaults = meet_defaults(None);
        let gone = Work {
            basis: published_on("p1"),
            ..lasting(100)
        };
        let unfit_copy = LocalWork::new(gone.clone(), &Baseline::default(), 1.0);
        assert_eq!(
            newer_of(&defaults, &draft_of(lasting(90), 100.0), &unfit_copy),
            Newer::Draft
        );
        let copy = LocalWork::new(lasting(90), &Baseline::default(), 1.0);
        assert_eq!(
            newer_of(&defaults, &draft_of(gone, 100.0), &copy),
            Newer::Browser
        );
    }

    #[test]
    fn a_draft_on_the_meets_schedule_beats_edits_made_on_an_older_one() {
        let defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: options(),
        }));
        let on = |version: &str, session_minutes: u32| Work {
            basis: published_on(version),
            ..lasting(session_minutes)
        };
        let draft = draft_of(on("p2", 90), 100.0);
        let kept_over_the_draft = LocalWork::new(on("p1", 100), &draft.baseline(), 1.0);
        assert!(kept_over_the_draft.unsaved);
        assert_eq!(
            newer_of(&defaults, &draft, &kept_over_the_draft),
            Newer::Draft
        );
    }

    #[test]
    fn a_draft_on_a_newer_schedule_says_so_only_when_it_replaces_unsaved_work() {
        let defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: options(),
        }));
        let on = |version: &str, session_minutes: u32| Work {
            basis: published_on(version),
            ..lasting(session_minutes)
        };
        let older = Baseline {
            work: Some(on("p1", 90)),
            draft_updated_at: None,
        };
        let opened_over = |work: Work| {
            let local = LocalWork::new(work, &older, 1.0);
            let start = starting_point(&defaults, Some(draft_of(on("p2", 60), 100.0)), Some(local));
            assert_eq!(start.options.session_minutes, 60);
            start.notice
        };
        assert_eq!(opened_over(on("p1", 100)), Some(NEWER_DRAFT_NOTICE));
        assert_eq!(opened_over(on("p1", 90)), None);
        assert_eq!(
            starting_point(&defaults, Some(draft_of(on("p2", 60), 100.0)), None).notice,
            None
        );

        let taken_down = |work: Work| {
            let local = LocalWork::new(work, &older, 1.0);
            let draft = draft_of(lasting(60), 100.0);
            let start = starting_point(&meet_defaults(None), Some(draft), Some(local));
            assert_eq!(start.options.session_minutes, 60);
            start.notice
        };
        assert_eq!(taken_down(on("p1", 100)), Some(UNPUBLISHED_CHANGES_NOTICE));
        assert_eq!(taken_down(on("p1", 90)), None);
    }

    #[test]
    fn work_just_published_live_is_saved_and_newer_than_the_draft_it_came_from() {
        let mut defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p1".to_owned()),
            options: options(),
        }));
        let on = |version: &str, session_minutes: u32| Work {
            basis: published_on(version),
            ..lasting(session_minutes)
        };
        let draft = draft_of(on("p1", 90), 100.0);
        let live = on("p2", 100);
        defaults.publish(&live);
        let published = Baseline {
            work: Some(live.clone()),
            draft_updated_at: Some(100.0),
        };
        let kept = LocalWork::new(live, &published, 1.0);
        assert!(!kept.unsaved);
        assert_eq!(newer_of(&defaults, &draft, &kept), Newer::Browser);
        let reopened = starting_point(&defaults, Some(draft.clone()), Some(kept));
        assert_eq!(reopened.options.session_minutes, 100);
        assert_eq!(reopened.notice, None);
        assert_eq!(reopened.baseline, published);

        let draft_never_read = Baseline {
            draft_updated_at: None,
            ..published
        };
        let edited = LocalWork::new(on("p2", 110), &draft_never_read, 1.0);
        assert!(edited.unsaved);
        assert_eq!(newer_of(&defaults, &draft, &edited), Newer::Browser);
        let saved_since = draft_of(on("p2", 60), 200.0);
        assert_eq!(newer_of(&defaults, &saved_since, &edited), Newer::Unclear);
    }

    #[test]
    fn a_copy_kept_by_an_older_site_counts_as_unsaved_work() {
        let older: LocalWork = serde_json::from_value(serde_json::json!({
            "options": serde_json::to_value(options()).unwrap(),
            "edits": [],
            "savedAt": 1
        }))
        .unwrap();
        assert_eq!(older.basis, entries_basis());
        assert_eq!(older.draft_updated_at, None);
        assert!(older.unsaved);
        assert_eq!(
            newer_of(&meet_defaults(None), &draft_of(lasting(90), 100.0), &older),
            Newer::Unclear
        );
    }

    #[test]
    fn a_meet_opens_on_the_newer_work_and_remembers_what_is_saved() {
        let defaults = meet_defaults(None);
        assert_eq!(
            starting_point(&defaults, None, None),
            Start {
                options: options(),
                edits: Vec::new(),
                basis: entries_basis(),
                built: false,
                notice: None,
                baseline: Baseline::default(),
            }
        );
        let draft = draft_of(lasting(90), 100.0);
        let opened = starting_point(&defaults, Some(draft.clone()), None);
        assert_eq!(opened.options.session_minutes, 90);
        assert_eq!(opened.baseline, draft.baseline());

        let edited = LocalWork::new(lasting(100), &draft.baseline(), 1.0);
        let resumed = starting_point(&defaults, Some(draft.clone()), Some(edited.clone()));
        assert_eq!(resumed.options.session_minutes, 100);
        assert_eq!(resumed.baseline, draft.baseline());

        let signed_out = starting_point(&defaults, None, Some(edited));
        assert!(signed_out.built);
        assert_eq!(signed_out.baseline.work, None);
        assert_eq!(signed_out.baseline.draft_updated_at, Some(100.0));
        let untouched = LocalWork::new(lasting(90), &draft.baseline(), 1.0);
        let signed_out = starting_point(&defaults, None, Some(untouched));
        assert_eq!(signed_out.baseline, draft.baseline());

        let saved_elsewhere = draft_of(lasting(60), 200.0);
        let own_work = LocalWork::new(lasting(100), &draft.baseline(), 1.0);
        let undecided = starting_point(&defaults, Some(saved_elsewhere), Some(own_work));
        assert_eq!(undecided.options.session_minutes, 100);
        assert_eq!(undecided.baseline.draft_updated_at, Some(100.0));
    }

    #[test]
    fn a_published_meet_opens_on_its_schedule_unless_the_work_was_made_on_it() {
        let mut published_options = options();
        published_options.platforms = vec!["Red".to_owned(), "Blue".to_owned()];
        let defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: published_options.clone(),
        }));
        let edit = BuilderEdit::SwapSessions {
            session: 1,
            with_session: 2,
        };
        let work = |basis: Basis| LocalWork {
            options: options(),
            edits: vec![edit.clone()],
            basis,
            saved_at: 1.0,
            draft_updated_at: None,
            unsaved: true,
        };
        let fresh = starting_point(&defaults, None, None);
        assert_eq!(fresh.options, published_options);
        assert_eq!(fresh.basis, published_on("p2"));
        assert!(fresh.built && fresh.notice.is_none() && fresh.edits.is_empty());
        let resumed = starting_point(&defaults, None, Some(work(published_on("p2"))));
        assert_eq!(resumed.edits, vec![edit.clone()]);
        assert_eq!(resumed.notice, None);
        let from_scratch = Basis {
            base: ScheduleBase::Entries,
            base_version: Some("p2".to_owned()),
        };
        let rebuilt = starting_point(&defaults, None, Some(work(from_scratch.clone())));
        assert_eq!(rebuilt.basis, from_scratch);
        assert_eq!(rebuilt.edits, vec![edit.clone()]);
        assert_eq!(rebuilt.notice, None);
        for stale in [published_on("p1"), entries_basis()] {
            let start = starting_point(&defaults, None, Some(work(stale)));
            assert_eq!(start.basis, published_on("p2"));
            assert!(start.edits.is_empty());
            assert_eq!(start.notice, Some(STALE_WORK_NOTICE));
        }
        let mut unpublished = meet_defaults(None);
        unpublished.version = Some("p3".to_owned());
        let gone = starting_point(&unpublished, None, Some(work(published_on("p2"))));
        assert_eq!(gone.basis.base_version.as_deref(), Some("p3"));
        assert!(!gone.built && gone.edits.is_empty());
        assert_eq!(gone.notice, Some(UNPUBLISHED_WORK_NOTICE));
        let entries_work = starting_point(&unpublished, None, Some(work(from_scratch)));
        assert_eq!(
            entries_work.basis,
            Basis {
                base: ScheduleBase::Entries,
                base_version: Some("p3".to_owned())
            }
        );
        assert_eq!(entries_work.edits, vec![edit.clone()]);
        assert_eq!(entries_work.notice, None);
        let opened_fresh = starting_point(&unpublished, None, None);
        assert_eq!(opened_fresh.basis.base_version.as_deref(), Some("p3"));
        let saved: SavedDraft = serde_json::from_value(serde_json::json!({
            "options": serde_json::to_value(options()).unwrap(),
            "edits": [],
            "basis": { "base": "published", "baseVersion": "p2" },
            "updatedAt": 1
        }))
        .unwrap();
        assert_eq!(saved.basis, published_on("p2"));
    }

    #[test]
    fn rebuilding_says_what_it_discards() {
        assert_eq!(
            rebuild_warning(false, 1),
            "Building again discards your edit."
        );
        assert_eq!(
            rebuild_warning(false, 4),
            "Building again discards your 4 edits."
        );
        assert_eq!(
            rebuild_warning(true, 0),
            "Rebuilding from scratch regroups the start list, with Sport80’s new lifters added and the lifters it no longer lists taken off, and replaces the published sessions when you publish."
        );
        assert_eq!(
            rebuild_warning(true, 2),
            "Rebuilding from scratch regroups the start list, with Sport80’s new lifters added and the lifters it no longer lists taken off, and replaces the published sessions when you publish. It also discards your 2 edits."
        );
        assert_eq!(
            cooldown_note("7:20 PM", "7:30 PM"),
            "Sport80 was checked at 7:20 PM, a few minutes ago. Check again after 7:30 PM."
        );
    }

    #[test]
    fn a_published_base_answer_parses_with_its_sport80_changes() {
        let preview: BuiltSchedule = serde_json::from_value(serde_json::json!({
            "athletes": 1,
            "sessions": [{
                "id": 3, "number": 1, "date": "2026-11-14", "startTime": "09:00:00", "weighInTime": "07:00:00",
                "groups": [{
                    "platform": "Red", "gender": "Female", "ageGroup": "open", "split": "", "label": "W 48",
                    "weightClasses": ["48"],
                    "athletes": [{ "key": "1|ann", "memberId": "1", "name": "Ann", "age": 25, "club": "Club", "gender": "Female", "weightClass": "48", "entryTotal": 100, "withdrawn": true }]
                }]
            }],
            "warnings": [],
            "changes": {
                "checkedAt": 1700000000000_u64,
                "added": [{
                    "athlete": { "key": "2|bea", "memberId": "2", "name": "Bea", "age": 22, "club": "", "gender": "Female", "weightClass": "48", "entryTotal": 90 },
                    "suggestion": { "session": 3, "number": 1, "platform": "Red" }
                }],
                "withdrawn": [{
                    "athlete": { "key": "1|ann", "memberId": "1", "name": "Ann", "age": 25, "club": "Club", "gender": "Female", "weightClass": "48", "entryTotal": 100, "withdrawn": true },
                    "place": { "session": 3, "number": 1, "platform": "Red" },
                    "occurrence": 0
                }],
                "addedNote": "1 new lifter isn’t placed, so they stay off the start list when you publish.",
                "withdrawnNote": "1 lifter is marked on the board. Remove takes them off the start list when you publish."
            }
        }))
        .unwrap();
        let athlete = &preview.sessions[0].groups[0].athletes[0];
        assert!(athlete.withdrawn);
        let changes = preview.changes.unwrap();
        assert_eq!(
            changes.added[0]
                .suggestion
                .as_ref()
                .map(BoardPlace::label)
                .as_deref(),
            Some("Session 1 · Red")
        );
        assert_eq!(
            changes.withdrawn_note,
            "1 lifter is marked on the board. Remove takes them off the start list when you publish."
        );
    }

    fn session(id: u32, number: u32) -> BuiltSession {
        BuiltSession {
            id,
            number,
            date: "2026-11-14".to_owned(),
            start_time: "09:00:00".to_owned(),
            weigh_in_time: "07:00:00".to_owned(),
            groups: Vec::new(),
            locked_platforms: Vec::new(),
        }
    }

    #[test]
    fn no_target_opens_onto_a_platform_convex_answers_as_locked() {
        let locked = BuiltSession {
            locked_platforms: vec!["Red".to_owned(), "red".to_owned()],
            ..session(1, 1)
        };
        let platforms = ["Red".to_owned(), "red".to_owned()];
        let labels = place_targets(&[locked, session(2, 2)], &platforms)
            .into_iter()
            .map(|target| target.label)
            .collect::<Vec<_>>();
        assert_eq!(labels, ["Session 2 · Red", "Session 2 · red"]);
    }

    #[test]
    fn an_athlete_can_move_to_every_other_session_and_platform() {
        let sessions = [session(4, 1), session(2, 2)];
        let platforms = ["Red".to_owned(), "Blue".to_owned()];
        assert_eq!(place_targets(&sessions, &platforms).len(), 4);
        let labels = move_targets(&sessions, &platforms, 4, "Red")
            .into_iter()
            .map(|target| (target.session, target.platform, target.label))
            .collect::<Vec<_>>();
        assert_eq!(
            labels,
            vec![
                (4, "Blue".to_owned(), "Session 1 · Blue".to_owned()),
                (2, "Red".to_owned(), "Session 2 · Red".to_owned()),
                (2, "Blue".to_owned(), "Session 2 · Blue".to_owned()),
            ]
        );
    }

    #[test]
    fn a_platform_reads_its_own_times_from_the_answer() {
        let answer: BuiltGroup = serde_json::from_value(serde_json::json!({
            "platform": "Blue", "label": "M 89", "weightClasses": ["89"], "athletes": [],
            "ownTimes": "Weigh-In 8:00 AM · Start 9:30 AM"
        }))
        .unwrap();
        assert_eq!(
            answer.own_times.as_deref(),
            Some("Weigh-In 8:00 AM · Start 9:30 AM")
        );
        let same: BuiltGroup = serde_json::from_value(serde_json::json!({
            "platform": "Red", "label": "W 58", "weightClasses": ["58"], "athletes": [], "ownTimes": null
        }))
        .unwrap();
        assert_eq!(same.own_times, None);
    }

    #[test]
    fn an_unscheduled_session_says_so() {
        let mut unscheduled = session(1, 1);
        unscheduled.start_time = String::new();
        unscheduled.date = String::new();
        assert_eq!(session_when(&unscheduled), "No Time");
        assert_eq!(session_when(&session(1, 1)), "November 14, 2026 · 9:00 AM");
    }

    #[test]
    fn the_servers_answers_parse() {
        let preview: BuiltSchedule = serde_json::from_value(serde_json::json!({
            "athletes": 1,
            "sessions": [{
                "id": 3, "number": 1, "date": "2026-11-14", "startTime": "09:00:00", "weighInTime": "07:00:00",
                "groups": [{
                    "platform": "Red", "gender": "Female", "ageGroup": "youth", "split": "", "label": "W 48 (Youth)",
                    "weightClasses": ["48"],
                    "athletes": [{ "key": "1|ann", "memberId": "1", "name": "Ann", "age": 15, "club": "Club", "gender": "Female", "weightClass": "48", "entryTotal": 100 }]
                }]
            }],
            "warnings": [{ "code": "unscheduled", "message": "1 session did not fit." }]
        }))
        .unwrap();
        assert_eq!(preview.sessions.len(), 1);
        let publications: Publications = serde_json::from_value(serde_json::json!({
            "organizer": false,
            "publications": [{ "id": "p1", "status": "pending", "createdAt": 1, "decidedAt": null }]
        }))
        .unwrap();
        assert_eq!(
            publications
                .publications
                .first()
                .map(|publication| publication_status_label(&publication.status)),
            Some("In Review")
        );
    }
}
