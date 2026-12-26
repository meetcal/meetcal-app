use crate::components::atlas_hook::AtlasHook;
use crate::routes::catalog::{self, MEET_SEARCH, MEET_SEARCH_PROMPT};
use crate::routes::{lifter_url, member_url, results_url};
use crate::shared::{
    address::{HistoryEntry, chosen, query_param, use_page_address},
    combobox::{Combobox, SuggestionCopy, Suggestions},
    format::{NO_VALUE, display_gender, recorded_or_dash, us_date, us_time, yes_no},
    loading::{Load, LoadState, load_error, load_meet_data, table_response},
    meets::load_meet_catalog,
    models::attempt,
    ui::{DataPage, DataStatus, SearchFieldLoading, StaticRowsTable},
};
use crate::utils::api::queries;
use crate::utils::atlas::AtlasSurface;
use leptos::leptos_dom::helpers::{TimeoutHandle, set_timeout_with_handle};
use leptos::prelude::*;
use meetcal_wire::answers::{Athlete, LiftingResult, Meet, ScheduleRow};
use meetcal_wire::names::fold;
use std::time::Duration;

fn session(value: Option<f64>) -> String {
    value
        .map(|value| {
            if value.fract() == 0.0 {
                format!("{value:.0}")
            } else {
                value.to_string()
            }
        })
        .unwrap_or_else(|| NO_VALUE.to_owned())
}

const APOSTROPHES: [char; 7] = [
    '\'', '\u{2019}', '\u{2018}', '\u{02bc}', '\u{00b4}', '`', '\u{2032}',
];

fn fold_meet_search(value: &str) -> String {
    fold(&value.replace(APOSTROPHES, ""))
}

fn folded_names(meets: &[Meet]) -> Vec<String> {
    meets
        .iter()
        .map(|row| fold_meet_search(&row.name))
        .collect()
}

fn meet_suggestions(meets: &[Meet], folded: &[String], query: &str, limit: usize) -> Vec<String> {
    if query.trim().chars().count() < 3 {
        return Vec::new();
    }
    let query = fold_meet_search(query);
    if query.is_empty() {
        return Vec::new();
    }
    meets
        .iter()
        .zip(folded)
        .filter(|(_, name)| name.contains(&query))
        .take(limit)
        .map(|(row, _)| row.name.clone())
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MeetSection {
    Schedule,
    StartList,
    Results,
}

const SECTION_PARAM: &str = "section";
const SECTION_INTENT_DWELL: Duration = Duration::from_millis(65);

impl MeetSection {
    const ALL: [MeetSection; 3] = [Self::Schedule, Self::StartList, Self::Results];

    fn value(self) -> &'static str {
        match self {
            Self::Schedule => "",
            Self::StartList => "start-list",
            Self::Results => "results",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Schedule => "Schedule",
            Self::StartList => "Start List",
            Self::Results => "Full Results",
        }
    }

    fn in_address(value: &str) -> Self {
        Self::ALL
            .into_iter()
            .find(|section| section.value() == value)
            .unwrap_or(Self::Schedule)
    }
}

#[component]
pub fn MeetCenter() -> impl IntoView {
    let page = use_page_address(catalog::MEET_CENTER);
    let meet = query_param("meet");
    let section_in_address = query_param(SECTION_PARAM);
    let section =
        Memo::new(move |_| section_in_address.with(|value| MeetSection::in_address(value)));
    let (meet_search, set_meet_search) = signal(meet.get_untracked());
    Effect::new(move |shown_before: Option<String>| {
        let shown = meet.get();
        if let Some(shown_before) = shown_before {
            if !shown.is_empty() {
                set_meet_search.set(shown.clone());
            } else if meet_search.get_untracked() == shown_before {
                set_meet_search.set(String::new());
            }
        }
        shown
    });
    let show_meet = Callback::new(move |(name, entry): (String, HistoryEntry)| {
        page.show(
            &[
                ("meet", &name),
                (SECTION_PARAM, section.get_untracked().value()),
            ],
            entry,
        );
    });
    let meets = load_meet_catalog();
    let expected = RwSignal::new(None::<(MeetSection, String)>);
    let expect = move |tab| {
        meet.try_with_untracked(|meet| expected.try_set(Some((tab, meet.clone()))));
    };
    let dwelling = StoredValue::new_local(None::<TimeoutHandle>);
    let stop_dwelling = move || {
        if let Some(timer) = dwelling.try_update_value(Option::take).flatten() {
            timer.clear();
        }
    };
    let dwell_on = move |tab| {
        if dwelling.with_value(Option::is_some) {
            return;
        }
        if let Ok(timer) = set_timeout_with_handle(
            move || {
                dwelling.try_set_value(None);
                expect(tab);
            },
            SECTION_INTENT_DWELL,
        ) {
            dwelling.set_value(Some(timer));
        }
    };
    on_cleanup(stop_dwelling);
    Effect::new(move |_| {
        meet.track();
        stop_dwelling();
        expected.set(None);
    });
    let visited = move |tab| {
        Memo::new(move |previous: Option<&Option<String>>| {
            let current = chosen(meet.get());
            let is_expected = expected.with(|expected| {
                expected.as_ref().is_some_and(|(section, meet)| {
                    *section == tab && current.as_ref() == Some(meet)
                })
            });
            if section.get() == tab || is_expected || previous == Some(&current) {
                current
            } else {
                None
            }
        })
    };
    let schedule = Load::keyed(visited(MeetSection::Schedule), |meet| {
        load_meet_data(meet, queries::MEET_SCHEDULE)
    });
    let athletes = Load::keyed(visited(MeetSection::StartList), |meet| {
        load_meet_data(meet, queries::MEET_ATHLETES)
    });
    let results = Load::keyed(visited(MeetSection::Results), |meet| {
        load_meet_data(meet, queries::MEET_RESULTS)
    });

    view! {
        <DataPage
            page=catalog::MEET_CENTER
        >
            {move || meets.with(|state| match state {
                LoadState::Idle | LoadState::Loading => view! { <SearchFieldLoading field=MEET_SEARCH /> }.into_any(),
                LoadState::Failed(error) => load_error("meets", error, move || meets.retry()),
                LoadState::Ready(meets) => view! { <MeetPicker meets=meets.to_vec() meet show_meet meet_search set_meet_search /> }.into_any(),
            })}

            {move || if meet.get().is_empty() { view! { <DataStatus message=MEET_SEARCH_PROMPT /> }.into_any() } else if meets.with(|state| matches!(state, LoadState::Loading)) { ().into_any() } else { view! {
                <div class="data-tabs" role="group" aria-label="Meet data">
                    {MeetSection::ALL.into_iter().map(|choice| view! {
                        <button
                            type="button"
                            class="data-tab"
                            aria-pressed=move || if section.get() == choice { "true" } else { "false" }
                            on:pointermove=move |_| dwell_on(choice)
                            on:pointerleave=move |_| stop_dwelling()
                            on:focus=move |_| dwell_on(choice)
                            on:blur=move |_| stop_dwelling()
                            on:pointerdown=move |_| expect(choice)
                            on:click=move |_| page.change(&[(SECTION_PARAM, choice.value())], HistoryEntry::Replace)
                        >
                            {choice.label()}
                        </button>
                    }).collect_view()}
                </div>
                <div role="region" aria-label=move || section.get().label()>
                    {move || match section.get() {
                        MeetSection::Schedule => table_response(schedule, None, SCHEDULE_HEADERS.len(), "schedule", table_schedule),
                        MeetSection::StartList => table_response(athletes, None, START_LIST_HEADERS.len(), "start list", table_athletes),
                        MeetSection::Results => table_response(results, None, RESULTS_HEADERS.len(), "meet results", table_results),
                    }}
                </div>
                <AtlasHook surface=AtlasSurface::MeetPage meet=meet.get() />
            }.into_any() }}
        </DataPage>
    }
}

#[component]
fn MeetPicker(
    meets: Vec<Meet>,
    meet: Memo<String>,
    show_meet: Callback<(String, HistoryEntry)>,
    meet_search: ReadSignal<String>,
    set_meet_search: WriteSignal<String>,
) -> impl IntoView {
    let folded = StoredValue::new(folded_names(&meets));
    let meets = StoredValue::new(meets);
    view! {
        <Combobox
                input_id=MEET_SEARCH.input_id
                label=MEET_SEARCH.label
                placeholder="Type at least 3 characters"
                input_class=MEET_SEARCH.input_class
                wrapper_class=MEET_SEARCH.wrapper_class
                list_class="meet-suggestions"
                value=meet_search
                suggestions=Signal::derive(move || {
                    let query = meet_search.get();
                    if !meet.get().is_empty() || query.trim().chars().count() < 3 {
                        return Suggestions::Idle;
                    }
                    Suggestions::Ready(meets.with_value(|meets| folded.with_value(|folded| meet_suggestions(meets, folded, &query, 8))))
                })
                copy=SuggestionCopy {
                    list_label: "Meet suggestions",
                    no_matches: "No matching meets",
                    failed: "Couldn’t load meets",
                }
                on_input=move |value: String| {
                    set_meet_search.set(value.clone());
                    if !meet.get_untracked().is_empty() && meet.get_untracked() != value {
                        show_meet.run((String::new(), HistoryEntry::Replace));
                    }
                }
                on_select=move |name: String| {
                    set_meet_search.set(name.clone());
                    show_meet.run((name, HistoryEntry::Push));
                }
                on_dismiss=|()| {}
            />
        {move || meets.with_value(|meets| meets.iter().find(|row| row.name == meet.get()).cloned()).map(|row| { let dates = meet_dates_line(&row); let venue = meet_venue_line(&row); view! {
            <article class="meet-summary"><div><span class="data-badge">{row.status}</span><h2>{row.name}</h2>
            <p>{dates}</p>
            {venue.map(|line| view! { <p>{line}</p> })}</div>
            <div class="meet-links">{row.venue_map_apple_url.map(|url| view! { <a href=url target="_blank" rel="noopener noreferrer">"Open venue map"</a> })}{row.venue_map_pdf_url.map(|url| view! { <a href=url target="_blank" rel="noopener noreferrer">"Venue PDF"</a> })}</div></article>
        }})}
    }
}

fn join_known(parts: &[&str], separator: &str) -> String {
    parts
        .iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(separator)
}

fn meet_venue_line(row: &Meet) -> Option<String> {
    let site = join_known(&[&row.venue_name, &row.venue_street], ", ");
    let state = join_known(&[&row.venue_state, &row.venue_zip], " ");
    let place = join_known(&[&row.venue_city, &state], ", ");
    let line = join_known(&[&site, &place], " · ");
    (!line.is_empty()).then_some(line)
}

fn meet_dates_line(row: &Meet) -> String {
    let dates = format!("{} – {}", us_date(&row.start_date), us_date(&row.end_date));
    let time_zone = row.time_zone.trim();
    if time_zone.is_empty() {
        dates
    } else {
        format!("{dates} · {time_zone}")
    }
}

const SCHEDULE_HEADERS: &[&str] = &[
    "Date",
    "Session",
    "Platform",
    "Weight Class",
    "Weigh-In",
    "Start",
];

const START_LIST_HEADERS: &[&str] = &[
    "Athlete",
    "Gender",
    "Age",
    "Weight Class",
    "Entry Total",
    "Club",
    "WSO",
    "Session",
    "Platform",
    "Adaptive",
];

const RESULTS_HEADERS: &[&str] = &[
    "Athlete",
    "Total",
    "Division",
    "Bodyweight",
    "S1",
    "S2",
    "S3",
    "Best Snatch",
    "C&J 1",
    "C&J 2",
    "C&J 3",
    "Best C&J",
    "Adaptive",
];

fn schedule_row(row: &ScheduleRow) -> AnyView {
    view! { <tr><td>{us_date(&row.date)}</td><td>{session(Some(row.session_id))}</td><td>{row.platform.clone()}</td><td>{row.weight_class.clone()}</td><td>{us_time(&row.weigh_in_time)}</td><td>{us_time(&row.start_time)}</td></tr> }.into_any()
}

fn athlete_row(row: &Athlete) -> AnyView {
    let athlete_url = member_url(&row.name, &row.member_id);
    view! { <tr><td><a class="data-athlete-link" href=athlete_url>{row.name.clone()}</a></td><td>{display_gender(&row.gender)}</td><td>{row.age}</td><td>{row.weight_class.to_string()}</td><td>{row.entry_total}</td><td>{row.club.clone()}</td><td>{row.wso.clone().unwrap_or_else(|| NO_VALUE.to_owned())}</td><td>{session(row.session_number)}</td><td>{row.session_platform.clone().unwrap_or_else(|| NO_VALUE.to_owned())}</td><td>{yes_no(row.adaptive)}</td></tr> }.into_any()
}

fn result_row(row: &LiftingResult) -> AnyView {
    let athlete_url = row.lifter_id.as_deref().map_or_else(
        || results_url(&row.name),
        |lifter| lifter_url(&row.name, lifter),
    );
    view! { <tr><td><a class="data-athlete-link" href=athlete_url>{row.name.clone()}</a></td><td><strong>{row.total}</strong></td><td>{row.age.clone()}</td><td>{recorded_or_dash(row.body_weight)}</td><td>{attempt(row.snatch1)}</td><td>{attempt(row.snatch2)}</td><td>{attempt(row.snatch3)}</td><td>{row.snatch_best}</td><td>{attempt(row.cj1)}</td><td>{attempt(row.cj2)}</td><td>{attempt(row.cj3)}</td><td>{row.cj_best}</td><td>{yes_no(row.adaptive)}</td></tr> }.into_any()
}

fn table_schedule(rows: &[ScheduleRow]) -> AnyView {
    view! { <StaticRowsTable headers=SCHEDULE_HEADERS rows=rows.to_vec() row=schedule_row empty_message="No schedule has been published for this meet." /> }.into_any()
}

fn table_athletes(rows: &[Athlete]) -> AnyView {
    view! { <StaticRowsTable headers=START_LIST_HEADERS rows=rows.to_vec() row=athlete_row empty_message="No start list has been published for this meet." /> }.into_any()
}

fn table_results(rows: &[LiftingResult]) -> AnyView {
    let mut rows = rows.to_vec();
    rows.sort_by(|left, right| right.total.total_cmp(&left.total));
    view! { <StaticRowsTable headers=RESULTS_HEADERS rows row=result_row empty_message="No results have been published for this meet." /> }.into_any()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meet(name: &str, start_date: &str) -> Meet {
        Meet {
            name: name.to_owned(),
            start_date: start_date.to_owned(),
            end_date: start_date.to_owned(),
            time_zone: "America/Los_Angeles".to_owned(),
            ..Meet::default()
        }
    }

    #[test]
    fn the_section_shown_is_the_one_in_the_address_or_the_schedule() {
        for section in MeetSection::ALL {
            assert_eq!(MeetSection::in_address(section.value()), section);
        }
        assert_eq!(MeetSection::in_address("standings"), MeetSection::Schedule);
        assert_eq!(MeetSection::Schedule.value(), "");
    }

    #[test]
    fn a_meet_with_no_time_zone_has_no_trailing_separator() {
        let known = meet("Open", "2026-06-20");
        assert!(meet_dates_line(&known).ends_with(" · America/Los_Angeles"));
        let unknown = Meet {
            time_zone: String::new(),
            ..meet("Open", "2026-06-20")
        };
        let line = meet_dates_line(&unknown);
        assert!(!line.contains('·'));
        assert_eq!(
            line,
            meet_dates_line(&known).replace(" · America/Los_Angeles", "")
        );
    }

    #[test]
    fn a_venue_line_joins_only_the_parts_that_are_known() {
        let venue = |name: &str, street: &str, city: &str, state: &str, zip: &str| Meet {
            venue_name: name.to_owned(),
            venue_street: street.to_owned(),
            venue_city: city.to_owned(),
            venue_state: state.to_owned(),
            venue_zip: zip.to_owned(),
            ..meet("Open", "2026-06-20")
        };
        let line = |row: &Meet| meet_venue_line(row).unwrap_or_default();
        assert_eq!(
            line(&venue("Hall", "1 Main St", "Raleigh", "NC", "27601")),
            "Hall, 1 Main St · Raleigh, NC 27601"
        );
        assert_eq!(line(&venue("Hall", "", "", "", "")), "Hall");
        assert_eq!(
            line(&venue("Hall", "", "Raleigh", "NC", "")),
            "Hall · Raleigh, NC"
        );
        assert_eq!(line(&venue("", " ", "", "NC", "")), "NC");
        assert_eq!(meet_venue_line(&venue("", "", "", "", "")), None);
    }

    #[test]
    fn absent_sessions_use_dash() {
        assert_eq!(session(None), "—");
        assert_eq!(session(Some(3.0)), "3");
    }

    #[test]
    fn meet_suggestions_require_three_characters_and_are_limited() {
        let meets = [
            meet("National Championships", "2026-01-01"),
            meet("National Open", "2025-01-01"),
        ];
        assert!(meet_suggestions(&meets, &folded_names(&meets), "na", 8).is_empty());
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "nat", 1),
            ["National Championships"]
        );
    }

    #[test]
    fn meet_suggestions_fold_spaces_and_apostrophes() {
        let meets = [
            meet(
                "2026\u{a0}IMWA WORLD MASTERS WEIGHTLIFTING CHAMPIONSHIP",
                "2026-10-01",
            ),
            meet("USAW Master\u{2019}s Nationals", "2026-03-01"),
            meet("USAMW Master's Nationals", "2026-04-01"),
        ];
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "2026 IMWA", 8),
            ["2026\u{a0}IMWA WORLD MASTERS WEIGHTLIFTING CHAMPIONSHIP"]
        );
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "masters  nationals", 8),
            ["USAW Master\u{2019}s Nationals", "USAMW Master's Nationals"]
        );
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "master\u{2019}s", 8).len(),
            3
        );
    }

    #[test]
    fn meet_suggestions_count_a_short_query_as_typed() {
        let meets = [
            meet("A's Open", "2026-01-01"),
            meet("Bass Classic", "2025-01-01"),
        ];
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "A's", 8),
            ["A's Open", "Bass Classic"]
        );
        assert_eq!(
            meet_suggestions(&meets, &folded_names(&meets), "A\u{2019}s", 8).len(),
            2
        );
        assert!(meet_suggestions(&meets, &folded_names(&meets), "'''", 8).is_empty());
        assert!(meet_suggestions(&meets, &folded_names(&meets), "A'", 8).is_empty());
    }
}
