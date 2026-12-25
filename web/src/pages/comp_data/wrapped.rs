use crate::routes::catalog;
use crate::shared::{
    address::{HistoryEntry, draft_of, query_param, use_page_address},
    athlete_autocomplete::AthleteAutocomplete,
    format::NO_VALUE,
    loading::{Load, LoadState, load_error},
    ui::{DataMetric, DataPage, DataStatus, StatusTone, TableSkeleton},
};
use crate::utils::api::{queries, query_with, sent_or_null};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct WrappedRequest {
    query: String,
    year: i32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    picked: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum WrappedAnswer {
    Athlete {
        name: String,
        stats: WrappedStats,
    },
    Ambiguous {
        names: Vec<String>,
        truncated: bool,
    },
    Narrow,
    TooManyResults {
        name: String,
    },
    #[serde(rename = "none")]
    NoResults {
        suggestions: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct WrappedStats {
    total_weight_lifted: f64,
    total_meets: u32,
    make_percentage: f64,
    best_snatch: f64,
    best_clean_jerk: f64,
    best_total: f64,
    average_total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    top_meet: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    improvement_from_first: Option<f64>,
    longest_make_streak: u32,
    #[serde(deserialize_with = "sent_or_null")]
    favorite_attempt: Option<u8>,
}

const WRAPPED_YEARS: std::ops::RangeInclusive<i32> = 1900..=2100;

fn wrapped_year(text: &str) -> Result<i32, String> {
    match text.trim().parse::<i32>() {
        Ok(year) if WRAPPED_YEARS.contains(&year) => Ok(year),
        _ => Err(format!(
            "Enter a year from {} to {}.",
            WRAPPED_YEARS.start(),
            WRAPPED_YEARS.end()
        )),
    }
}

const WRAPPED_PATH: &str = "/wrapped";
const PICKED_FROM_THE_MATCHES: &str = "1";

fn wrapped_request(
    athlete: &str,
    year: &str,
    picked: &str,
    current_year: i32,
) -> Option<WrappedRequest> {
    if athlete.is_empty() {
        return None;
    }
    let year = if year.is_empty() {
        current_year
    } else {
        wrapped_year(year).ok()?
    };
    Some(WrappedRequest {
        query: athlete.to_owned(),
        year,
        picked: picked == PICKED_FROM_THE_MATCHES,
    })
}

struct WrappedFields {
    athlete: String,
    year: String,
    year_problem: Option<String>,
}

impl WrappedFields {
    fn of(athlete: String, year_in_address: String, current_year: i32) -> Self {
        let year = if year_in_address.is_empty() {
            current_year.to_string()
        } else {
            year_in_address
        };
        Self {
            athlete,
            year_problem: wrapped_year(&year).err(),
            year,
        }
    }
}

#[component]
pub fn Wrapped() -> impl IntoView {
    let current_year = crate::utils::page::this_year();
    let page = use_page_address(WRAPPED_PATH);
    let athlete_in_address = query_param("athlete");
    let year_in_address = query_param("year");
    let picked_in_address = query_param("picked");
    let request = Memo::new(move |_| {
        wrapped_request(
            &athlete_in_address.get(),
            &year_in_address.get(),
            &picked_in_address.get(),
            current_year,
        )
    });
    let fields = draft_of(move || {
        WrappedFields::of(
            athlete_in_address.get(),
            year_in_address.get(),
            current_year,
        )
    });
    let wrapped = Load::new(
        move || request.get(),
        |request| async move {
            query_with::<WrappedAnswer, _>(queries::WRAPPED, &request)
                .await
                .map(|answer| (request, answer))
        },
    );
    let build = move || {
        let (athlete, year) = fields.with_untracked(|fields| {
            (fields.athlete.trim().to_owned(), wrapped_year(&fields.year))
        });
        if athlete.is_empty() {
            return;
        }
        fields.update(|fields| fields.year_problem = year.clone().err());
        let Ok(year) = year else {
            return;
        };
        let asked = WrappedRequest {
            query: athlete.clone(),
            year,
            picked: false,
        };
        page.ask(
            wrapped,
            &asked,
            &[("athlete", &athlete), ("year", &year.to_string())],
        );
    };
    let pick = Callback::new(move |(athlete, year): (String, i32)| {
        page.show(
            &[
                ("athlete", &athlete),
                ("year", &year.to_string()),
                ("picked", PICKED_FROM_THE_MATCHES),
            ],
            HistoryEntry::Push,
        );
    });
    view! { <DataPage page=catalog::WRAPPED>
        <form class="data-query-form" on:submit=move |event| { event.prevent_default(); build(); }>
            <AthleteAutocomplete
                value=Signal::derive(move || fields.with(|fields| fields.athlete.clone()))
                on_change=move |athlete| fields.update(|fields| fields.athlete = athlete)
                input_id="wrapped-athlete"
                wrapper_class="data-query-grow"
            />
            <label>"Year"<input class="data-filter data-year-input" inputmode="numeric" maxlength="4" prop:value=move || fields.with(|fields| fields.year.clone()) on:input=move |event| fields.update(|fields| { fields.year = event_target_value(&event); fields.year_problem = None; }) /></label>
            <button class="data-search-button" type="submit">"Build wrapped"</button>
        </form>
        {move || fields.with(|fields| fields.year_problem.clone()).map(|message| view! { <DataStatus message tone=StatusTone::Error /> })}
        {move || wrapped.with(|state| match state {
            LoadState::Idle => view! { <DataStatus message="Enter an athlete to build their yearly recap." /> }.into_any(),
            LoadState::Loading => view! { <TableSkeleton columns=3 /> }.into_any(),
            LoadState::Failed(error) => load_error("wrapped", error, move || wrapped.retry()),
            LoadState::Ready((request, answer)) => match answer {
                WrappedAnswer::Athlete { name, stats } => report(name, request.year, stats),
                WrappedAnswer::Ambiguous { names, truncated } => choices(&request.query, request.year, names, *truncated, pick),
                WrappedAnswer::Narrow | WrappedAnswer::TooManyResults { .. } | WrappedAnswer::NoResults { .. } => view! { <DataStatus message=format!("Could not build wrapped: {}", unavailable_message(request, answer)) tone=StatusTone::Error /> }.into_any(),
            },
        })}
    </DataPage> }
}

fn unavailable_message(request: &WrappedRequest, answer: &WrappedAnswer) -> String {
    let WrappedRequest { query, year, .. } = request;
    match answer {
        WrappedAnswer::Narrow => format!("Too many athletes match {query}. Type more of the name."),
        WrappedAnswer::TooManyResults { name } => format!(
            "{name} has more {year} results than one search returns, so a Wrapped would miss some."
        ),
        WrappedAnswer::NoResults { suggestions } if suggestions.is_empty() => {
            format!("No {year} results found for {query}.")
        }
        WrappedAnswer::NoResults { suggestions } => format!(
            "No {year} results found for {query}. Try: {}.",
            suggestions.join(", ")
        ),
        WrappedAnswer::Athlete { .. } | WrappedAnswer::Ambiguous { .. } => {
            format!("No {year} results found for {query}.")
        }
    }
}

fn format_improvement(improvement: Option<f64>) -> String {
    match improvement {
        None => NO_VALUE.to_owned(),
        Some(0.0) => "Steady".to_owned(),
        Some(change) => format!("{change:+}kg"),
    }
}

fn report(athlete_name: &str, year: i32, stats: &WrappedStats) -> AnyView {
    view! { <h2 class="data-section-title">{format!("{year} Wrapped — {athlete_name}")}</h2><div class="data-metric-grid"><DataMetric label="Meets" value=stats.total_meets.to_string() /><DataMetric label="Make rate" value=format!("{:.1}%", stats.make_percentage) /><DataMetric label="Best snatch" value=format!("{}kg", stats.best_snatch) /><DataMetric label="Best C&J" value=format!("{}kg", stats.best_clean_jerk) /><DataMetric label="Best total" value=format!("{}kg", stats.best_total) /><DataMetric label="Average total" value=format!("{:.1}kg", stats.average_total) /><DataMetric label="Weight lifted" value=format!("{}kg", stats.total_weight_lifted) /><DataMetric label="First-to-last" value=format_improvement(stats.improvement_from_first) /><DataMetric label="Longest make streak" value=stats.longest_make_streak.to_string() /><DataMetric label="Favorite attempt" value=stats.favorite_attempt.map(|value| value.to_string()).unwrap_or_else(|| NO_VALUE.to_owned()) /></div><div class="wrapped-top-meet"><span>"Top meet"</span><strong>{stats.top_meet.clone().unwrap_or_else(|| NO_VALUE.to_owned())}</strong></div> }.into_any()
}

fn choices(
    query: &str,
    year: i32,
    names: &[String],
    more_than_shown: bool,
    pick: Callback<(String, i32)>,
) -> AnyView {
    let message = if more_than_shown {
        format!("Many athletes match {query}. Pick one, or type more of the name.")
    } else {
        format!("Several athletes match {query}. Pick one.")
    };
    view! {
        <DataStatus message tone=StatusTone::Announced />
        <div class="wrapped-choices" role="group" aria-label="Matching athletes">
            {names.iter().cloned().map(|name| {
                let athlete = name.clone();
                view! {
                    <button type="button" on:click=move |_| pick.run((athlete.clone(), year))>{name}</button>
                }
            }).collect_view()}
        </div>
    }
    .into_any()
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_years_are_the_servers() {
        let server = include_str!("../../../../convex/lib/requestLimits.ts");
        for (name, year) in [
            ("FIRST_WRAPPED_YEAR", WRAPPED_YEARS.start()),
            ("LAST_WRAPPED_YEAR", WRAPPED_YEARS.end()),
        ] {
            assert!(
                server.contains(&format!("export const {name} = {year};")),
                "{name} differs"
            );
        }
    }

    #[test]
    fn the_year_must_be_one_the_server_answers_for() {
        assert_eq!(wrapped_year(" 2026 "), Ok(2026));
        assert_eq!(wrapped_year("1900"), Ok(1900));
        for bad in ["", "abc", "202", "1899", "2101", "20.5"] {
            assert!(wrapped_year(bad).is_err(), "{bad}");
        }
    }

    use super::*;
    use crate::utils::api::{read_body, wire, wire_fixture};
    use serde_json::json;

    #[test]
    fn every_kind_of_wrapped_answer_reads_the_servers_answer() {
        let answers: Vec<WrappedAnswer> =
            wire::read(queries::WRAPPED, wire_fixture!("results.wrapped"));
        let kinds: Vec<_> = answers
            .iter()
            .map(|answer| match answer {
                WrappedAnswer::Athlete { .. } => "athlete",
                WrappedAnswer::Ambiguous { .. } => "ambiguous",
                WrappedAnswer::Narrow => "narrow",
                WrappedAnswer::TooManyResults { .. } => "tooManyResults",
                WrappedAnswer::NoResults { .. } => "none",
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "athlete",
                "ambiguous",
                "athlete",
                "none",
                "tooManyResults",
                "narrow"
            ]
        );
    }

    fn answer(value: serde_json::Value) -> WrappedAnswer {
        read_body(
            queries::WRAPPED,
            &serde_json::value::to_raw_value(&value).unwrap(),
        )
        .unwrap()
    }

    fn request(query: &str) -> WrappedRequest {
        WrappedRequest {
            query: query.to_owned(),
            year: 2026,
            picked: false,
        }
    }

    #[test]
    fn the_form_starts_from_the_address_and_says_when_its_year_cannot_be_built() {
        let blank = WrappedFields::of(String::new(), String::new(), 2027);
        assert_eq!((blank.year.as_str(), blank.year_problem), ("2027", None));
        let bad = WrappedFields::of("Ann Lee".to_owned(), "1066".to_owned(), 2027);
        assert_eq!(
            (bad.athlete.as_str(), bad.year.as_str()),
            ("Ann Lee", "1066")
        );
        assert!(bad.year_problem.is_some());
    }

    #[test]
    fn an_address_names_the_wrapped_it_opens() {
        assert_eq!(wrapped_request("", "2026", "", 2027), None);
        assert_eq!(
            wrapped_request("Ann Lee", "2026", "", 2027),
            Some(WrappedRequest {
                query: "Ann Lee".to_owned(),
                year: 2026,
                picked: false
            })
        );
        assert_eq!(
            wrapped_request("Ann Lee", "", "", 2027).map(|request| request.year),
            Some(2027)
        );
        assert_eq!(
            wrapped_request("Ann Lee", "2026", "1", 2027).map(|request| request.picked),
            Some(true)
        );
        assert_eq!(wrapped_request("Ann Lee", "20x6", "", 2027), None);
        assert_eq!(wrapped_request("Ann Lee", "1066", "", 2027), None);
    }

    #[test]
    fn requests_send_the_query_and_year_and_picked_only_when_set() {
        assert_eq!(
            serde_json::to_value(request("Test Athlete")).unwrap(),
            json!({"query": "Test Athlete", "year": 2026})
        );
        let picked = WrappedRequest {
            picked: true,
            ..request("Ann Smith")
        };
        assert_eq!(
            serde_json::to_value(picked).unwrap(),
            json!({"query": "Ann Smith", "year": 2026, "picked": true})
        );
    }

    #[test]
    fn an_athlete_answer_reads_its_stats_even_as_floats() {
        let parsed = answer(json!({
            "kind": "athlete",
            "name": "Test Athlete",
            "stats": {
                "totalWeightLifted": 1234.0, "totalMeets": 3.0, "makePercentage": 83.33333333333334,
                "bestSnatch": 100.0, "bestCleanJerk": 125.5, "bestTotal": 225.0, "averageTotal": 212.5,
                "topMeet": "Spring Open", "improvementFromFirst": -5.0, "longestMakeStreak": 7.0,
                "favoriteAttempt": 2.0, "yearRank": "Meet Regular"
            }
        }));
        assert_eq!(
            parsed,
            WrappedAnswer::Athlete {
                name: "Test Athlete".to_owned(),
                stats: WrappedStats {
                    total_weight_lifted: 1234.0,
                    total_meets: 3,
                    make_percentage: 83.33333333333334,
                    best_snatch: 100.0,
                    best_clean_jerk: 125.5,
                    best_total: 225.0,
                    average_total: 212.5,
                    top_meet: Some("Spring Open".to_owned()),
                    improvement_from_first: Some(-5.0),
                    longest_make_streak: 7,
                    favorite_attempt: Some(2),
                },
            }
        );
    }

    #[test]
    fn an_athlete_answer_without_a_top_meet_change_or_favorite_reads_them_as_none() {
        let WrappedAnswer::Athlete { stats, .. } = answer(json!({
            "kind": "athlete",
            "name": "Test Athlete",
            "stats": {
                "totalWeightLifted": 0.0, "totalMeets": 1.0, "makePercentage": 0.0,
                "bestSnatch": 0.0, "bestCleanJerk": 0.0, "bestTotal": 0.0, "averageTotal": 0.0,
                "topMeet": null, "improvementFromFirst": null, "longestMakeStreak": 0.0,
                "favoriteAttempt": null, "yearRank": "Rising Star"
            }
        })) else {
            panic!("expected an athlete");
        };
        assert_eq!(stats.top_meet, None);
        assert_eq!(stats.improvement_from_first, None);
        assert_eq!(stats.favorite_attempt, None);
    }

    #[test]
    fn the_other_kinds_read_as_themselves() {
        assert_eq!(
            answer(
                json!({"kind": "ambiguous", "names": ["Ann Smith", "John Smith"], "truncated": true})
            ),
            WrappedAnswer::Ambiguous {
                names: vec!["Ann Smith".to_owned(), "John Smith".to_owned()],
                truncated: true,
            }
        );
        assert_eq!(answer(json!({"kind": "narrow"})), WrappedAnswer::Narrow);
        assert_eq!(
            answer(json!({"kind": "tooManyResults", "name": "Test Athlete"})),
            WrappedAnswer::TooManyResults {
                name: "Test Athlete".to_owned()
            }
        );
        assert_eq!(
            answer(json!({"kind": "none", "suggestions": ["Ann Lee"]})),
            WrappedAnswer::NoResults {
                suggestions: vec!["Ann Lee".to_owned()]
            }
        );
    }

    #[test]
    fn an_unknown_kind_or_a_malformed_answer_is_an_error() {
        for value in [
            json!({"kind": "something"}),
            json!({"names": ["Ann Lee"]}),
            json!({"kind": "ambiguous", "names": ["Ann Lee"]}),
            json!({"kind": "none"}),
            json!({"kind": "athlete", "name": "Test Athlete"}),
            json!({"kind": "athlete", "name": "Test Athlete", "stats": {"totalMeets": 2.5}}),
        ] {
            assert!(
                read_body::<WrappedAnswer>(
                    queries::WRAPPED,
                    &serde_json::value::to_raw_value(&value).unwrap()
                )
                .is_err(),
                "{value}"
            );
        }
    }

    #[test]
    fn unavailable_answers_say_why() {
        let smith = request("Smith");
        assert_eq!(
            unavailable_message(&smith, &WrappedAnswer::Narrow),
            "Too many athletes match Smith. Type more of the name."
        );
        assert_eq!(
            unavailable_message(
                &smith,
                &WrappedAnswer::TooManyResults {
                    name: "John Smith".to_owned()
                }
            ),
            "John Smith has more 2026 results than one search returns, so a Wrapped would miss some."
        );
        assert_eq!(
            unavailable_message(
                &request("Ann"),
                &WrappedAnswer::NoResults {
                    suggestions: vec!["Ann Lee".to_owned(), "Ann Smith".to_owned()]
                }
            ),
            "No 2026 results found for Ann. Try: Ann Lee, Ann Smith."
        );
        assert_eq!(
            unavailable_message(
                &request("Zzqx"),
                &WrappedAnswer::NoResults {
                    suggestions: vec![]
                }
            ),
            "No 2026 results found for Zzqx."
        );
    }

    #[test]
    fn first_to_last_reads_like_the_apps() {
        assert_eq!(format_improvement(None), "—");
        assert_eq!(format_improvement(Some(0.0)), "Steady");
        assert_eq!(format_improvement(Some(12.0)), "+12kg");
        assert_eq!(format_improvement(Some(-5.5)), "-5.5kg");
    }
}
