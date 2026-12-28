use crate::utils::api::{
    Basis, BuilderDay, BuilderEdit, BuilderOptions, BuiltSession, Defaults, Grouping, MeetMatch,
    PublicationStatus, PublishedSchedule, SavedDraft, ScheduleBase, SessionOrder, Work,
    place_label,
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
    pub name: &'static str,
    pub min: u32,
    pub max: u32,
}

pub(crate) const SESSION_MINUTES: Limit = Limit {
    field: "sessionMinutes",
    name: "Session length",
    min: 15,
    max: 480,
};
pub(crate) const BREAK_MINUTES: Limit = Limit {
    field: "breakMinutes",
    name: "Break between sessions",
    min: 0,
    max: 240,
};
pub(crate) const MAX_ATHLETES_PER_PLATFORM: Limit = Limit {
    field: "maxAthletesPerPlatform",
    name: "Max athletes per platform",
    min: 1,
    max: 60,
};
pub(crate) const MAX_SESSIONS_PER_DAY: Limit = Limit {
    field: "maxSessionsPerDay",
    name: "Max sessions per day",
    min: 1,
    max: 30,
};

impl Defaults {
    pub(crate) fn fits(&self, basis: &Basis) -> bool {
        match &self.published {
            Some(published) => basis.base_version == published.version,
            None => basis.base == ScheduleBase::Entries,
        }
    }

    pub(crate) fn publish(&mut self, live: &Work, source: Option<Work>) {
        self.version.clone_from(&live.basis.base_version);
        self.published = Some(PublishedSchedule {
            version: live.basis.base_version.clone(),
            options: live.options.clone(),
            source,
        });
    }
}

impl SavedDraft {
    pub(crate) fn baseline(&self) -> Baseline {
        Baseline {
            work: Some(self.work.clone()),
            draft_updated_at: Some(self.updated_at),
        }
    }
}

pub(crate) fn is_sport80_link(text: &str) -> bool {
    let text = text.trim().to_ascii_lowercase();
    text.starts_with("http://") || text.starts_with("https://") || text.contains("sport80.com/")
}

pub(crate) fn match_details(found: &MeetMatch) -> String {
    use crate::shared::format::us_date;
    let dates = match (found.start_date.as_str(), found.end_date.as_str()) {
        ("", _) => String::new(),
        (start, end) if end.is_empty() || end == start => us_date(start),
        (start, end) => format!("{} – {}", us_date(start), us_date(end)),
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

pub(crate) fn publication_status_label(status: PublicationStatus) -> &'static str {
    match status {
        PublicationStatus::Pending => "In Review",
        PublicationStatus::Live => "Live",
        PublicationStatus::Approved => "Approved",
        PublicationStatus::Rejected => "Rejected",
        PublicationStatus::Superseded => "Replaced",
        PublicationStatus::Expired => "Expired",
        PublicationStatus::Unknown => "Unknown",
    }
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
#[serde(rename_all = "camelCase", from = "StoredWork")]
pub(crate) struct LocalWork {
    #[serde(flatten)]
    pub work: Work,
    pub saved_at: f64,
    pub draft_updated_at: Option<f64>,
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
            work,
            saved_at,
            draft_updated_at: baseline.draft_updated_at,
            unsaved,
        }
    }

    fn baseline(&self) -> Baseline {
        Baseline {
            work: (!self.unsaved).then(|| self.work.clone()),
            draft_updated_at: self.draft_updated_at,
        }
    }
}

impl SetAside {
    pub(crate) fn browser_copy(self, saved_at: f64) -> LocalWork {
        LocalWork {
            work: self.kept,
            saved_at,
            draft_updated_at: self.kept_revision,
            unsaved: true,
        }
    }

    pub(crate) fn carried_onto(self, defaults: &Defaults) -> Option<Self> {
        let published = defaults.published.as_ref()?;
        let kept = self.offered.clone();
        Some(Self {
            offered: published.without_live_edits(self.offered)?,
            kept,
            ..self
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Newer {
    Draft,
    Browser,
    Unclear,
}

pub(crate) fn newer_of(defaults: &Defaults, draft: &SavedDraft, local: &LocalWork) -> Newer {
    if local.work.matches(&draft.work) {
        return Newer::Draft;
    }
    let local_fits = defaults.fits(&local.work.basis);
    if local_fits != defaults.fits(&draft.work.basis) {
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredWork {
    options: BuilderOptions,
    edits: Vec<BuilderEdit>,
    #[serde(default)]
    basis: Basis,
    saved_at: f64,
    #[serde(default)]
    draft_updated_at: Option<f64>,
    #[serde(default = "unsaved_until_known")]
    unsaved: bool,
}

impl From<StoredWork> for LocalWork {
    fn from(stored: StoredWork) -> Self {
        Self {
            work: Work {
                options: stored.options,
                edits: stored.edits,
                basis: stored.basis,
            },
            saved_at: stored.saved_at,
            draft_updated_at: stored.draft_updated_at,
            unsaved: stored.unsaved,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Start {
    pub work: Work,
    pub built: bool,
    pub notice: Option<&'static str>,
    pub baseline: Baseline,
    pub set_aside: Option<SetAside>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SetAside {
    pub offered: Work,
    pub kept: Work,
    pub kept_revision: Option<f64>,
    pub draft_seen: Option<f64>,
}

impl PublishedSchedule {
    fn without_live_edits(&self, mut work: Work) -> Option<Work> {
        let source = self
            .source
            .as_ref()
            .filter(|source| source.basis == work.basis);
        if source.is_some_and(|source| {
            source.options == work.options && source.edits.starts_with(&work.edits)
        }) {
            return None;
        }
        if work.basis.base == ScheduleBase::Published {
            let live = source.map_or(&[][..], |source| &source.edits);
            let shared = live
                .iter()
                .zip(&work.edits)
                .take_while(|(live, kept)| live == kept)
                .count();
            work.edits.drain(..shared);
            for live in live.iter().skip(shared) {
                if !matches!(live, BuilderEdit::SetSessionTime { .. })
                    && let Some(at) = work.edits.iter().position(|kept| kept == live)
                {
                    work.edits.remove(at);
                }
            }
            if work.edits.is_empty() {
                return None;
            }
            work.options.clone_from(&self.options);
        }
        work.basis.base_version.clone_from(&self.version);
        Some(work)
    }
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
            local.unsaved && !defaults.fits(&local.work.basis) && !local.work.matches(&draft.work)
        });
    let replaced = local
        .as_ref()
        .filter(|_| replaces_unsaved_work)
        .map(|local| (local.work.clone(), local.draft_updated_at));
    let newest = match (draft, local) {
        (Some(draft), Some(local)) if newer_of(defaults, &draft, &local) != Newer::Draft => {
            let edits_that_draft =
                local.unsaved && local.draft_updated_at == Some(draft.updated_at);
            let baseline = if edits_that_draft {
                draft.baseline()
            } else {
                local.baseline()
            };
            Some((local.work.clone(), baseline))
        }
        (Some(draft), _) => Some((draft.work.clone(), draft.baseline())),
        (None, Some(local)) => Some((local.work.clone(), local.baseline())),
        (None, None) => None,
    };
    let entries_now = Basis {
        base: ScheduleBase::Entries,
        base_version: defaults.version.clone(),
    };
    let fits = newest
        .as_ref()
        .is_some_and(|(work, _)| defaults.fits(&work.basis));
    let draft_seen = newest
        .as_ref()
        .and_then(|(_, baseline)| baseline.draft_updated_at);
    let left_to_offer = defaults.published.as_ref().and_then(|published| {
        let stale = newest
            .as_ref()
            .filter(|_| !fits)
            .map(|(work, _)| (work.clone(), draft_seen));
        [replaced, stale]
            .into_iter()
            .flatten()
            .find_map(|(kept, kept_revision)| {
                Some(SetAside {
                    offered: published.without_live_edits(kept.clone())?,
                    kept,
                    kept_revision,
                    draft_seen,
                })
            })
    });
    let opens_the_same_work = fits
        && left_to_offer
            .as_ref()
            .zip(newest.as_ref())
            .is_some_and(|(left, (work, _))| left.offered.matches(work));
    let set_aside = left_to_offer.filter(|_| !opens_the_same_work);
    let says_replaced = replaces_unsaved_work && !opens_the_same_work;
    let notice = match (&newest, &defaults.published) {
        (_, Some(_)) if fits => says_replaced.then_some(NEWER_DRAFT_NOTICE),
        (_, None) if fits => says_replaced.then_some(UNPUBLISHED_CHANGES_NOTICE),
        (Some(_), Some(_)) => Some(STALE_WORK_NOTICE),
        (Some(_), None) => Some(UNPUBLISHED_WORK_NOTICE),
        (None, _) => None,
    };
    let baseline = Baseline {
        work: None,
        draft_updated_at: set_aside
            .as_ref()
            .map_or(draft_seen, |aside| aside.kept_revision),
    };
    let unedited = |options: &BuilderOptions, basis| Work {
        options: options.clone(),
        edits: Vec::new(),
        basis,
    };
    match (newest, defaults.published.as_ref()) {
        (Some((work, baseline)), published) if fits => Start {
            work: Work {
                basis: if published.is_some() {
                    work.basis
                } else {
                    entries_now
                },
                ..work
            },
            built: true,
            notice,
            baseline,
            set_aside,
        },
        (_, Some(published)) => {
            let work = unedited(&published.options, published_basis(published));
            Start {
                baseline: Baseline {
                    work: Some(work.clone()),
                    ..baseline
                },
                work,
                built: true,
                notice,
                set_aside,
            }
        }
        (_, None) => Start {
            work: unedited(&defaults.options, entries_now),
            built: false,
            notice,
            baseline,
            set_aside,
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
                limit.name, limit.min, limit.max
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
    use crate::shared::format::us_date;
    let mut days = Vec::new();
    for day in form.days.iter().filter(|day| day.included) {
        let first_start = day.first_start.trim();
        if !is_clock(first_start) {
            return Err(format!(
                "Enter a first start time for {}.",
                us_date(&day.date)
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
                us_date(&day.date),
                WEIGH_IN_MINUTES / 60
            ));
        }
        if start + session_minutes > MINUTES_PER_DAY {
            return Err(format!(
                "The first session on {} would end after midnight.",
                us_date(&day.date)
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

const REBUILD_PUBLISHED: &str = "Rebuilding from scratch regroups the start list, with Sport80’s new athletes added and the athletes it no longer lists taken off, and replaces the published sessions when you publish.";

pub(crate) fn cooldown_note(checked_at: &str, next_check_at: &str) -> String {
    format!(
        "Sport80 was checked at {checked_at}, a few minutes ago. Check again after {next_check_at}."
    )
}

pub(crate) fn session_when(session: &BuiltSession) -> String {
    use crate::shared::format::{us_date, us_time};
    if session.is_scheduled() {
        format!(
            "{} · {}",
            us_date(&session.date),
            us_time(&session.start_time)
        )
    } else {
        "No Time".to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::sources::assert_server_limits;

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
        assert_server_limits(
            server,
            "MAX_",
            &[
                ("MAX_BUILDER_DAYS", MAX_BUILDER_DAYS as f64),
                ("MAX_BUILDER_PLATFORMS", MAX_BUILDER_PLATFORMS as f64),
                ("MAX_PLATFORM_NAME_LENGTH", MAX_PLATFORM_NAME_LENGTH as f64),
                ("MAX_BUILDER_EDITS", MAX_BUILDER_EDITS as f64),
                ("MINUTES_PER_DAY", f64::from(MINUTES_PER_DAY)),
                ("WEIGH_IN_MINUTES", f64::from(WEIGH_IN_MINUTES)),
            ],
            &[],
        );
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
        let sent = serde_json::to_value(&saved.work.options).unwrap();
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
        SavedDraft { work, updated_at }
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
            source: None,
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
            source: None,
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
            assert_eq!(start.work.options.session_minutes, 60);
            (start.notice, start.set_aside)
        };
        assert_eq!(opened_over(on("p1", 100)), (Some(NEWER_DRAFT_NOTICE), None));
        assert_eq!(opened_over(on("p1", 90)), (None, None));
        assert_eq!(
            starting_point(&defaults, Some(draft_of(on("p2", 60), 100.0)), None).notice,
            None
        );

        let taken_down = |work: Work| {
            let local = LocalWork::new(work, &older, 1.0);
            let draft = draft_of(lasting(60), 100.0);
            let start = starting_point(&meet_defaults(None), Some(draft), Some(local));
            assert_eq!(start.work.options.session_minutes, 60);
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
            source: None,
        }));
        let on = |version: &str, session_minutes: u32| Work {
            basis: published_on(version),
            ..lasting(session_minutes)
        };
        let draft = draft_of(on("p1", 90), 100.0);
        let live = on("p2", 100);
        defaults.publish(&live, None);
        let published = Baseline {
            work: Some(live.clone()),
            draft_updated_at: Some(100.0),
        };
        let kept = LocalWork::new(live, &published, 1.0);
        assert!(!kept.unsaved);
        assert_eq!(newer_of(&defaults, &draft, &kept), Newer::Browser);
        let reopened = starting_point(&defaults, Some(draft.clone()), Some(kept));
        assert_eq!(reopened.work.options.session_minutes, 100);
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
        assert_eq!(older.work.basis, entries_basis());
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
                work: Work {
                    options: options(),
                    edits: Vec::new(),
                    basis: entries_basis(),
                },
                built: false,
                notice: None,
                baseline: Baseline::default(),
                set_aside: None,
            }
        );
        let draft = draft_of(lasting(90), 100.0);
        let opened = starting_point(&defaults, Some(draft.clone()), None);
        assert_eq!(opened.work.options.session_minutes, 90);
        assert_eq!(opened.baseline, draft.baseline());

        let edited = LocalWork::new(lasting(100), &draft.baseline(), 1.0);
        let resumed = starting_point(&defaults, Some(draft.clone()), Some(edited.clone()));
        assert_eq!(resumed.work.options.session_minutes, 100);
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
        assert_eq!(undecided.work.options.session_minutes, 100);
        assert_eq!(undecided.baseline.draft_updated_at, Some(100.0));
    }

    #[test]
    fn a_published_meet_opens_on_its_schedule_unless_the_work_was_made_on_it() {
        let mut published_options = options();
        published_options.platforms = vec!["Red".to_owned(), "Blue".to_owned()];
        let defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: published_options.clone(),
            source: None,
        }));
        let edit = BuilderEdit::SwapSessions {
            session: 1,
            with_session: 2,
        };
        let work = |basis: Basis| LocalWork {
            work: Work {
                options: options(),
                edits: vec![edit.clone()],
                basis,
            },
            saved_at: 1.0,
            draft_updated_at: None,
            unsaved: true,
        };
        let fresh = starting_point(&defaults, None, None);
        assert_eq!(fresh.work.options, published_options);
        assert_eq!(fresh.work.basis, published_on("p2"));
        assert!(fresh.built && fresh.notice.is_none() && fresh.work.edits.is_empty());
        let resumed = starting_point(&defaults, None, Some(work(published_on("p2"))));
        assert_eq!(resumed.work.edits, vec![edit.clone()]);
        assert_eq!(resumed.notice, None);
        let from_scratch = Basis {
            base: ScheduleBase::Entries,
            base_version: Some("p2".to_owned()),
        };
        let rebuilt = starting_point(&defaults, None, Some(work(from_scratch.clone())));
        assert_eq!(rebuilt.work.basis, from_scratch);
        assert_eq!(rebuilt.work.edits, vec![edit.clone()]);
        assert_eq!(rebuilt.notice, None);
        for stale in [published_on("p1"), entries_basis()] {
            let base = stale.base;
            let start = starting_point(&defaults, None, Some(work(stale)));
            let set_aside = start.set_aside.unwrap().offered;
            assert_eq!(set_aside.edits, vec![edit.clone()]);
            assert_eq!(set_aside.basis.base, base);
            assert!(defaults.fits(&set_aside.basis));
            assert_eq!(start.work.basis, published_on("p2"));
            assert!(start.work.edits.is_empty());
            assert_eq!(start.notice, Some(STALE_WORK_NOTICE));
        }
        let mut unpublished = meet_defaults(None);
        unpublished.version = Some("p3".to_owned());
        let gone = starting_point(&unpublished, None, Some(work(published_on("p2"))));
        assert_eq!(gone.work.basis.base_version.as_deref(), Some("p3"));
        assert!(!gone.built && gone.work.edits.is_empty());
        assert_eq!(gone.notice, Some(UNPUBLISHED_WORK_NOTICE));
        assert_eq!(gone.set_aside, None);
        let entries_work = starting_point(&unpublished, None, Some(work(from_scratch)));
        assert_eq!(
            entries_work.work.basis,
            Basis {
                base: ScheduleBase::Entries,
                base_version: Some("p3".to_owned())
            }
        );
        assert_eq!(entries_work.work.edits, vec![edit.clone()]);
        assert_eq!(entries_work.notice, None);
        let opened_fresh = starting_point(&unpublished, None, None);
        assert_eq!(opened_fresh.work.basis.base_version.as_deref(), Some("p3"));
        let saved: SavedDraft = serde_json::from_value(serde_json::json!({
            "options": serde_json::to_value(options()).unwrap(),
            "edits": [],
            "basis": { "base": "published", "baseVersion": "p2" },
            "updatedAt": 1
        }))
        .unwrap();
        assert_eq!(saved.work.basis, published_on("p2"));
    }

    #[test]
    fn work_set_aside_is_offered_without_the_edits_that_are_already_live() {
        let swap = |session: u32| BuilderEdit::SwapSessions {
            session,
            with_session: session + 1,
        };
        let work = |base: ScheduleBase, sessions: &[u32]| Work {
            options: options(),
            edits: sessions.iter().copied().map(swap).collect(),
            basis: Basis {
                base,
                base_version: Some("p1".to_owned()),
            },
        };
        let mut current = options();
        current.session_minutes += 30;
        let offered = |source: Option<Work>, kept: Work| {
            let defaults = meet_defaults(Some(PublishedSchedule {
                version: Some("p2".to_owned()),
                options: current.clone(),
                source,
            }));
            let local = LocalWork::new(
                kept,
                &Baseline {
                    work: None,
                    draft_updated_at: Some(100.0),
                },
                1.0,
            );
            let saved_elsewhere = SavedDraft {
                updated_at: 200.0,
                work: work(ScheduleBase::Published, &[5]),
            };
            let start = starting_point(&defaults, Some(saved_elsewhere), Some(local));
            start.set_aside.map(|aside| {
                assert_eq!(aside.draft_seen, Some(200.0));
                assert_eq!(aside.kept.basis.base_version.as_deref(), Some("p1"));
                assert!(defaults.fits(&aside.offered.basis));
                (
                    start.baseline.draft_updated_at,
                    aside.offered.options,
                    aside.offered.edits,
                )
            })
        };
        use ScheduleBase::{Entries, Published};
        let kept = |edits: &[u32]| {
            let edits = edits.iter().copied().map(swap).collect();
            Some((Some(100.0), current.clone(), edits))
        };
        let other_browsers_draft = Some((Some(200.0), current.clone(), vec![swap(5)]));
        let live = Some(work(Published, &[1, 3]));
        assert_eq!(
            offered(live.clone(), work(Published, &[1, 3, 7])),
            kept(&[7])
        );
        assert_eq!(offered(live.clone(), work(Published, &[1, 7])), kept(&[7]));
        assert_eq!(offered(live.clone(), work(Published, &[7])), kept(&[7]));
        assert_eq!(
            offered(Some(work(Published, &[3])), work(Published, &[1, 3])),
            kept(&[1])
        );
        for already_live in [&[1, 3][..], &[1]] {
            assert_eq!(
                offered(live.clone(), work(Published, already_live)),
                other_browsers_draft
            );
        }
        let rebuilt = Some(work(Entries, &[1, 3]));
        assert_eq!(
            offered(rebuilt.clone(), work(Entries, &[1])),
            other_browsers_draft
        );
        assert_eq!(
            offered(rebuilt, work(Entries, &[1, 7])),
            Some((Some(100.0), options(), vec![swap(1), swap(7)]))
        );
    }

    #[test]
    fn a_session_retimed_twice_is_offered_at_the_time_its_browser_last_set() {
        let on = |version: &str, times: &[&str]| Work {
            options: options(),
            edits: times
                .iter()
                .map(|time| BuilderEdit::SetSessionTime {
                    session: 1,
                    date: "2026-11-14".to_owned(),
                    start_time: (*time).to_owned(),
                })
                .collect(),
            basis: published_on(version),
        };
        let offered = |live: &[&str], kept: &[&str]| {
            let defaults = meet_defaults(Some(PublishedSchedule {
                version: Some("p2".to_owned()),
                options: options(),
                source: Some(on("p1", live)),
            }));
            let local = LocalWork::new(on("p1", kept), &Baseline::default(), 1.0);
            starting_point(&defaults, None, Some(local))
                .set_aside
                .map(|aside| aside.offered)
        };
        assert_eq!(
            offered(&["10:00"], &["09:00", "10:00"]),
            Some(on("p2", &["09:00", "10:00"]))
        );
        assert_eq!(
            offered(&["09:00", "10:00"], &["10:00", "09:00"]),
            Some(on("p2", &["10:00", "09:00"]))
        );
        assert_eq!(
            offered(&["09:00"], &["09:00", "10:00"]),
            Some(on("p2", &["10:00"]))
        );
        assert_eq!(offered(&["09:00", "10:00"], &["09:00"]), None);
    }

    #[test]
    fn nothing_is_set_aside_when_the_draft_already_holds_it() {
        let swap = BuilderEdit::SwapSessions {
            session: 1,
            with_session: 2,
        };
        let on = |version: &str, edits: &[BuilderEdit]| Work {
            options: options(),
            edits: edits.to_vec(),
            basis: published_on(version),
        };
        let defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: options(),
            source: None,
        }));
        let opened_over = |draft: Work| {
            let local = LocalWork::new(
                on("p1", std::slice::from_ref(&swap)),
                &Baseline::default(),
                1.0,
            );
            let start = starting_point(&defaults, Some(draft_of(draft, 100.0)), Some(local));
            (start.notice, start.set_aside.is_some())
        };
        assert_eq!(
            opened_over(on("p2", std::slice::from_ref(&swap))),
            (None, false)
        );
        assert_eq!(
            opened_over(on("p2", &[swap.clone(), swap.clone()])),
            (Some(NEWER_DRAFT_NOTICE), true)
        );
    }

    #[test]
    fn publishing_carries_set_aside_edits_onto_the_new_version_without_the_published_ones() {
        let swap = |session: u32| BuilderEdit::SwapSessions {
            session,
            with_session: session + 1,
        };
        let on = |version: &str, sessions: &[u32]| Work {
            options: options(),
            edits: sessions.iter().copied().map(swap).collect(),
            basis: published_on(version),
        };
        let mut defaults = meet_defaults(Some(PublishedSchedule {
            version: Some("p2".to_owned()),
            options: options(),
            source: None,
        }));
        defaults.publish(&on("p3", &[]), Some(on("p2", &[1])));
        let carried = |sessions: &[u32]| {
            let aside = SetAside {
                offered: on("p2", sessions),
                kept: on("p1", sessions),
                kept_revision: None,
                draft_seen: None,
            };
            aside.carried_onto(&defaults).map(|aside| {
                let offered = aside.offered.clone();
                let reopened = starting_point(&defaults, None, Some(aside.browser_copy(1.0)));
                assert_eq!(reopened.set_aside.unwrap().offered, offered);
                offered
            })
        };
        assert_eq!(carried(&[1, 7]), Some(on("p3", &[7])));
        assert_eq!(carried(&[7]), Some(on("p3", &[7])));
        assert_eq!(carried(&[1]), None);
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
            "Rebuilding from scratch regroups the start list, with Sport80’s new athletes added and the athletes it no longer lists taken off, and replaces the published sessions when you publish."
        );
        assert_eq!(
            rebuild_warning(true, 2),
            "Rebuilding from scratch regroups the start list, with Sport80’s new athletes added and the athletes it no longer lists taken off, and replaces the published sessions when you publish. It also discards your 2 edits."
        );
        assert_eq!(
            cooldown_note("7:20 PM", "7:30 PM"),
            "Sport80 was checked at 7:20 PM, a few minutes ago. Check again after 7:30 PM."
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
    fn an_unscheduled_session_says_so() {
        let mut unscheduled = session(1, 1);
        unscheduled.start_time = String::new();
        unscheduled.date = String::new();
        assert_eq!(session_when(&unscheduled), "No Time");
        assert_eq!(session_when(&session(1, 1)), "November 14, 2026 · 9:00 AM");
    }
}
