use crate::components::guide::{GuideList, GuideSection, GuideSections};
use crate::routes::catalog;
use crate::shared::{
    address::{HistoryEntry, draft_of, query_param, use_page_address},
    athlete_autocomplete::AthleteAutocomplete,
    format::NO_VALUE,
    loading::{Load, LoadState, load_error},
    ui::{DataMetric, DataPage, DataStatus, StatusTone, TableSkeleton},
};
use crate::utils::api::{queries, query_with};
use leptos::prelude::*;
use meetcal_wire::answers::{WrappedAnswer, WrappedRequest, WrappedStats};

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

const HOW_WRAPPED_WORKS: [GuideSection; 4] = [
    GuideSection {
        title: "What Athlete Wrapped Shows",
        text: "Athlete Wrapped turns one athlete’s competition year in Olympic weightlifting into a short set of numbers, built from the results MeetCal has for that year.",
        list: GuideList::Points(&[
            "Meets entered, average total, and the meet with the highest total",
            "Best snatch, best clean and jerk, and best total, in kilograms",
            "Make rate, the share of attempts that were good lifts, and the longest streak of makes",
            "Progress from the first meet of the year to the last",
        ]),
    },
    GuideSection {
        title: "How to Build a Wrapped",
        text: "It takes a few seconds, on a phone or a computer.",
        list: GuideList::Steps(&[
            "Type an athlete’s name and pick a match from the suggestions.",
            "Enter the competition year. The current year is filled in for you.",
            "Select Build Wrapped. If several athletes match the name, choose the right one from the list.",
            "Copy the page address to share the finished Wrapped.",
        ]),
    },
    GuideSection {
        title: "What You Can Enter",
        text: "Use the athlete’s name as it appears in USA Weightlifting or USA Masters Weightlifting results, and any year with results on file. A full name works best. If the year has no results for that athlete, the page says so and suggests similar names when it can.",
        list: GuideList::None,
    },
    GuideSection {
        title: "Who Can Use It",
        text: "Athlete Wrapped is free for everyone. You do not need an account or a subscription.",
        list: GuideList::None,
    },
];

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
    let selection_year = match picked {
        PICKED_FROM_THE_MATCHES => Some(year),
        _ => wrapped_year(picked).ok(),
    };
    Some(WrappedRequest::new(athlete, year, selection_year))
}

struct WrappedFields {
    athlete: String,
    year: String,
    year_problem: Option<String>,
    selection_year: Option<i32>,
}

impl WrappedFields {
    fn of(
        athlete: String,
        year_in_address: String,
        current_year: i32,
        selection_year: Option<i32>,
    ) -> Self {
        let year = if year_in_address.is_empty() {
            current_year.to_string()
        } else {
            year_in_address
        };
        Self {
            athlete,
            selection_year,
            year_problem: wrapped_year(&year).err(),
            year,
        }
    }
}

#[component]
pub fn Wrapped() -> impl IntoView {
    let current_year = crate::utils::page::this_year();
    let page = use_page_address(catalog::WRAPPED);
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
            request.with(|current| current.as_ref().and_then(WrappedRequest::selection_year)),
        )
    });
    let wrapped = Load::new(
        move || request.get(),
        |request| async move {
            query_with(queries::WRAPPED, &request)
                .await
                .map(|answer| (request, answer))
        },
    );
    let build = move || {
        let (athlete, year, selected) = fields.with_untracked(|fields| {
            (
                fields.athlete.trim().to_owned(),
                wrapped_year(&fields.year),
                fields.selection_year,
            )
        });
        if athlete.is_empty() {
            return;
        }
        fields.update(|fields| fields.year_problem = year.clone().err());
        let Ok(year) = year else {
            return;
        };
        let selected = selected.map(|original| {
            if WrappedRequest::is_choice(&athlete) {
                original
            } else {
                year
            }
        });
        let asked = WrappedRequest::new(&athlete, year, selected);
        let year_text = year.to_string();
        let mut params = vec![("athlete", athlete.as_str()), ("year", &year_text)];
        let picked;
        if let Some(original) = selected {
            picked = if original == year {
                PICKED_FROM_THE_MATCHES.to_owned()
            } else {
                original.to_string()
            };
            params.push(("picked", &picked));
        }
        page.ask(wrapped, &asked, &params);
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
                on_change=move |athlete| fields.update(|fields| { fields.athlete = athlete; fields.selection_year = None; })
                input_id="wrapped-athlete"
                wrapper_class="data-query-grow"
            />
            <label>"Year"<input class="data-filter data-year-input" inputmode="numeric" maxlength="4" prop:value=move || fields.with(|fields| fields.year.clone()) on:input=move |event| fields.update(|fields| { fields.year = event_target_value(&event); fields.year_problem = None; }) /></label>
            <button class="data-search-button" type="submit">"Build Wrapped"</button>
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
        <div class="no-print"><GuideSections sections=&HOW_WRAPPED_WORKS /></div>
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

fn format_make_rate(stats: &WrappedStats) -> String {
    stats
        .make_rate()
        .map_or_else(|| NO_VALUE.to_owned(), |rate| format!("{rate:.1}%"))
}

fn report(athlete_name: &str, year: i32, stats: &WrappedStats) -> AnyView {
    view! { <h2 class="data-section-title">{format!("{year} Wrapped: {athlete_name}")}</h2><div class="data-metric-grid"><DataMetric label="Meets" value=stats.total_meets.to_string() /><DataMetric label="Make Rate" value=format_make_rate(stats) /><DataMetric label="Best Snatch" value=format!("{}kg", stats.best_snatch) /><DataMetric label="Best C&J" value=format!("{}kg", stats.best_clean_jerk) /><DataMetric label="Best Total" value=format!("{}kg", stats.best_total) /><DataMetric label="Average Total" value=format!("{:.1}kg", stats.average_total) /><DataMetric label="Weight Lifted" value=format!("{}kg", stats.total_weight_lifted) /><DataMetric label="First-to-Last" value=format_improvement(stats.improvement_from_first) /><DataMetric label="Longest Make Streak" value=stats.longest_make_streak.to_string() /><DataMetric label="Favorite Attempt" value=stats.favorite_attempt.map(|value| value.to_string()).unwrap_or_else(|| NO_VALUE.to_owned()) /></div><div class="wrapped-top-meet"><span>"Top meet"</span><strong>{stats.top_meet.clone().unwrap_or_else(|| NO_VALUE.to_owned())}</strong></div> }.into_any()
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
    use serde_json::json;

    #[test]
    fn a_year_without_a_recorded_attempt_shows_a_dash_for_the_make_rate() {
        let taken = WrappedStats {
            attempts_taken: 6,
            make_percentage: 250.0 / 3.0,
            ..WrappedStats::default()
        };
        assert_eq!(format_make_rate(&taken), "83.3%");
        assert_eq!(format_make_rate(&WrappedStats::default()), NO_VALUE);
    }

    fn request(query: &str) -> WrappedRequest {
        WrappedRequest::new(query, 2026, None)
    }

    #[test]
    fn the_form_starts_from_the_address_and_says_when_its_year_cannot_be_built() {
        let blank = WrappedFields::of(String::new(), String::new(), 2027, None);
        assert_eq!((blank.year.as_str(), blank.year_problem), ("2027", None));
        let bad = WrappedFields::of("Ann Lee".to_owned(), "1066".to_owned(), 2027, None);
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
            Some(request("Ann Lee"))
        );
        assert_eq!(
            wrapped_request("Ann Lee", "", "", 2027).map(|request| request.year),
            Some(2027)
        );
        assert_eq!(
            wrapped_request("Ann Lee", "2026", "1", 2027)
                .and_then(|request| request.selection_year()),
            Some(2026)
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
        let picked = WrappedRequest::new("Ann Smith", 2026, Some(2026));
        assert_eq!(
            serde_json::to_value(picked).unwrap(),
            json!({"query": "Ann Smith", "year": 2026, "picked": true})
        );
        let previous = wrapped_request("Ann Smith", "2025", "2026", 2027).unwrap();
        assert_eq!(
            serde_json::to_value(previous).unwrap(),
            json!({"query": "Ann Smith", "year": 2025, "picked": true, "pickedYear": 2026})
        );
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
