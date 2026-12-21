use std::collections::HashSet;

use super::{
    address::{HistoryEntry, query_param, use_page_address},
    catalog,
    format::{NO_VALUE, display_gender, display_weight_class},
    loading::{Load, LoadState, load_error, load_meet_data, select_response},
    meets::load_meet_catalog,
    models::{Athlete, normalize},
    ui::{DataMetric, DataPage, DataStatus, FilterSelect, StaticRowsTable, TableSkeleton},
};
use crate::components::atlas_hook::AtlasHook;
use crate::utils::api::{queries, query_with};
use crate::utils::atlas::AtlasSurface;
use leptos::prelude::*;
use serde::{Deserialize, Serialize, de::IgnoredAny};

#[derive(Clone, PartialEq, Serialize)]
struct StatsQuery {
    wso: String,
    meet: String,
}

#[derive(Clone, Deserialize)]
struct WsoMeetStats {
    total_athletes: usize,
    total_weight_lifted: f64,
    snatch_make_rate: i64,
    cj_make_rate: i64,
    combined_make_rate: i64,
    athlete_results: Vec<IgnoredAny>,
    #[serde(default)]
    meet_athletes: Option<usize>,
    #[serde(default)]
    wso_coverage: WsoCoverage,
    #[serde(default)]
    members: Vec<WsoMember>,
}

#[derive(Clone, Deserialize)]
struct WsoMember {
    name: String,
    gender: String,
    weight_class: String,
    club: String,
    entry_total: f64,
    snatch_best: Option<f64>,
    cj_best: Option<f64>,
    total: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum WsoCoverage {
    None,
    Partial,
    #[default]
    Full,
}

#[component]
pub fn WsoDashboard() -> impl IntoView {
    let page = use_page_address("/wso-dashboard");
    let meet = query_param("meet");
    let wso = query_param("wso");
    let meets = load_meet_catalog();
    let athletes = Load::new(
        move || meet.get(),
        |meet| load_meet_data::<Athlete>(meet, queries::MEET_ATHLETES),
    );
    let stats = Load::new(
        move || StatsQuery {
            wso: wso.get(),
            meet: meet.get(),
        },
        |query| async move {
            if query.wso.is_empty() || query.meet.is_empty() {
                return Ok(None);
            }
            query_with::<WsoMeetStats, _>(queries::WSO_MEET_STATS, &query)
                .await
                .map(Some)
                .map_err(|error| error.to_string())
        },
    );
    view! { <DataPage page=catalog::WSO_DASHBOARD>
        {move || select_response(meets, "Loading meets…", "meets", |meets| {
                let meets = meets.iter().map(|row| row.name.clone()).collect::<Vec<_>>();
                view! { <div class="data-filters">
                    <FilterSelect
                        label="Meet"
                        placeholder="Choose a meet"
                        values=meets
                        selected=meet
                        wide=true
                        on_select=move |meet: String| page.show(&[("meet", &meet)], HistoryEntry::Push)
                    />
                    {move || if meet.with(String::is_empty) { ().into_any() } else {
                        athletes.with(|state| match state {
                            LoadState::Ready(rows) => {
                                let options = roster_wsos(rows);
                                if options.is_empty() {
                                    view! { <DataStatus message="This meet’s start list doesn’t list athletes’ WSOs." /> }.into_any()
                                } else {
                                    view! { <FilterSelect label="WSO" placeholder="Choose a WSO" values=options selected=wso wide=true on_select=move |wso: String| page.show(&[("meet", &meet.get_untracked()), ("wso", &wso)], HistoryEntry::Push) /> }.into_any()
                                }
                            }
                            LoadState::Failed(error) => load_error("the meet’s WSOs", error, move || athletes.retry()),
                            LoadState::Loading => view! { <DataStatus message="Loading the meet’s WSOs…" /> }.into_any(),
                        })
                    }}
                </div> }.into_any()
        })}
        {move || if meet.with(String::is_empty) || wso.with(String::is_empty) {
            view! { <DataStatus message="Choose a meet and WSO to view its dashboard." /> }.into_any()
        } else {
            stats.with(|state| match state {
                LoadState::Loading => view! { <TableSkeleton columns=ATHLETE_HEADERS.len() /> }.into_any(),
                LoadState::Failed(error) => load_error("WSO dashboard", error, move || stats.retry()),
                LoadState::Ready(Some(stats)) => view! { {dashboard(stats)} <AtlasHook surface=AtlasSurface::CoachView meet=meet.get() /> }.into_any(),
                LoadState::Ready(None) => view! { <DataStatus message="Choose a meet and WSO to view its dashboard." /> }.into_any(),
            })
        }}
    </DataPage> }
}

fn roster_wsos(athletes: &[Athlete]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut wsos = athletes
        .iter()
        .filter_map(|athlete| athlete.wso.as_deref())
        .map(str::trim)
        .filter(|wso| !wso.is_empty() && seen.insert(normalize(wso)))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    wsos.sort_by_key(|wso| normalize(wso));
    wsos
}

fn lift(value: Option<f64>) -> String {
    value.map_or_else(|| NO_VALUE.to_owned(), |value| value.to_string())
}

fn wso_count(count: usize, coverage: WsoCoverage) -> String {
    match coverage {
        WsoCoverage::Full => count.to_string(),
        WsoCoverage::Partial if count > 0 => format!("{count}+"),
        WsoCoverage::Partial | WsoCoverage::None => NO_VALUE.to_owned(),
    }
}

fn empty_message(coverage: WsoCoverage) -> &'static str {
    match coverage {
        WsoCoverage::Full => "No athletes from this WSO were found at the meet.",
        WsoCoverage::Partial => {
            "No athletes are listed under this WSO, but part of this meet's start list doesn't include WSOs."
        }
        WsoCoverage::None => {
            "This meet's start list doesn't include WSOs, so its WSO athletes can't be shown."
        }
    }
}

fn dashboard_metrics(stats: &WsoMeetStats) -> Vec<(&'static str, String)> {
    let lifted = !stats.athlete_results.is_empty();
    let rate = |rate: i64| {
        if lifted {
            format!("{rate}%")
        } else {
            NO_VALUE.to_owned()
        }
    };
    vec![
        (
            "Meet athletes",
            stats
                .meet_athletes
                .map_or_else(|| NO_VALUE.to_owned(), |count| count.to_string()),
        ),
        (
            "WSO athletes",
            wso_count(stats.total_athletes, stats.wso_coverage),
        ),
        ("Snatch makes", rate(stats.snatch_make_rate)),
        ("C&J makes", rate(stats.cj_make_rate)),
        ("Combined makes", rate(stats.combined_make_rate)),
        (
            "Weight lifted",
            if lifted {
                format!("{}kg", stats.total_weight_lifted)
            } else {
                NO_VALUE.to_owned()
            },
        ),
    ]
}

fn dashboard(stats: &WsoMeetStats) -> AnyView {
    let metrics = dashboard_metrics(stats)
        .into_iter()
        .map(|(label, value)| view! { <DataMetric label value /> })
        .collect_view();
    view! { <div class="data-metric-grid">{metrics}</div>
    <StaticRowsTable headers=ATHLETE_HEADERS rows=stats.members.clone() row=athlete_row empty_message=empty_message(stats.wso_coverage) /> }.into_any()
}

const ATHLETE_HEADERS: &[&str] = &[
    "Athlete",
    "Gender",
    "Class",
    "Club",
    "Entry total",
    "Snatch",
    "C&J",
    "Total",
];

fn athlete_row(row: &WsoMember) -> AnyView {
    view! { <tr><td>{row.name.clone()}</td><td>{display_gender(&row.gender)}</td><td>{display_weight_class(&row.weight_class)}</td><td>{row.club.clone()}</td><td>{row.entry_total}</td><td>{lift(row.snatch_best)}</td><td>{lift(row.cj_best)}</td><td>{lift(row.total)}</td></tr> }.into_any()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{wire, wire_fixture};

    fn stats(json: &str) -> WsoMeetStats {
        serde_json::from_str(json).unwrap()
    }

    const NO_RESULTS: &str = r#"{"total_athletes":1,"gold_medals":0,"silver_medals":0,"bronze_medals":0,"total_prs":0,"perfect_6_for_6":0,"total_weight_lifted":0,"snatch_make_rate":0,"cj_make_rate":0,"combined_make_rate":0,"athlete_results":[]"#;

    #[test]
    fn a_wsos_stats_read_the_servers_answer() {
        let answers: Vec<WsoMeetStats> = wire::read(
            queries::WSO_MEET_STATS,
            wire_fixture!("reference.wsoMeetStats"),
        );
        let shapes: Vec<_> = answers
            .iter()
            .map(|stats| {
                (
                    stats.total_athletes,
                    stats.meet_athletes,
                    stats.wso_coverage,
                    stats.members.len(),
                )
            })
            .collect();
        assert_eq!(shapes, [(2, Some(3), WsoCoverage::Partial, 2)]);
        let metrics = dashboard_metrics(&answers[0]);
        assert_eq!(
            metrics,
            [
                ("Meet athletes", "3".to_owned()),
                ("WSO athletes", "2+".to_owned()),
                ("Snatch makes", "80%".to_owned()),
                ("C&J makes", "80%".to_owned()),
                ("Combined makes", "80%".to_owned()),
                ("Weight lifted", "384kg".to_owned()),
            ]
        );
    }

    #[test]
    fn a_member_without_a_result_shows_dashes_and_a_meet_without_results_shows_no_numbers() {
        let answer = stats(&format!(
            r#"{NO_RESULTS},"meet_athletes":4,"wso_coverage":"full","members":[{{"name":"Casey","gender":"Men","weight_class":"88","club":"C","entry_total":250,"snatch_best":null,"cj_best":null,"total":null}}]}}"#
        ));
        assert_eq!(answer.members[0].total, None);
        assert_eq!(lift(answer.members[0].total), "\u{2014}");
        let metrics = dashboard_metrics(&answer);
        assert_eq!(metrics[0], ("Meet athletes", "4".to_owned()));
        assert_eq!(metrics[1], ("WSO athletes", "1".to_owned()));
        assert!(metrics[2..].iter().all(|(_, value)| value == NO_VALUE));
    }

    #[test]
    fn an_answer_from_before_the_members_were_sent_still_reads() {
        let answer = stats(&format!("{NO_RESULTS}}}"));
        assert!(answer.members.is_empty());
        assert_eq!(answer.meet_athletes, None);
        assert_eq!(answer.wso_coverage, WsoCoverage::Full);
        assert_eq!(dashboard_metrics(&answer)[0].1, NO_VALUE);
    }

    #[test]
    fn coverage_decides_the_wso_count_and_the_empty_message() {
        assert_eq!(wso_count(2, WsoCoverage::Full), "2");
        assert_eq!(wso_count(0, WsoCoverage::Full), "0");
        assert_eq!(wso_count(1, WsoCoverage::Partial), "1+");
        assert_eq!(wso_count(0, WsoCoverage::Partial), "\u{2014}");
        assert_eq!(wso_count(0, WsoCoverage::None), "\u{2014}");
        assert_eq!(
            empty_message(WsoCoverage::None),
            "This meet's start list doesn't include WSOs, so its WSO athletes can't be shown."
        );
        assert_ne!(
            empty_message(WsoCoverage::Partial),
            "No athletes from this WSO were found at the meet."
        );
        let partial = stats(&format!(
            r#"{NO_RESULTS},"meet_athletes":2,"wso_coverage":"partial","members":[]}}"#
        ));
        assert_eq!(partial.wso_coverage, WsoCoverage::Partial);
    }

    fn entrant(name: &str, wso: Option<&str>) -> Athlete {
        Athlete {
            member_id: None,
            name: name.to_owned(),
            age: 25.0,
            club: "Club".to_owned(),
            wso: wso.map(str::to_owned),
            gender: "Female".to_owned(),
            weight_class: "69".to_owned(),
            entry_total: 200.0,
            adaptive: false,
            session_number: None,
            session_platform: None,
        }
    }

    #[test]
    fn the_wso_choices_are_the_rosters_own() {
        let athletes = [
            entrant("A", Some("Florida")),
            entrant("B", Some(" florida ")),
            entrant("C", Some("Carolina")),
            entrant("D", None),
            entrant("E", Some("")),
        ];
        assert_eq!(roster_wsos(&athletes), ["Carolina", "Florida"]);
        assert!(roster_wsos(&[entrant("A", None)]).is_empty());
    }
}
