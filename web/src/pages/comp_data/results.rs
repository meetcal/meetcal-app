use crate::routes::{catalog, lifter_url, other_results_url, results_url};
use crate::shared::{
    address::{HistoryEntry, chosen, query_param, use_page_address},
    athlete_autocomplete::AthleteAutocomplete,
    filters::{SortDirection, sort_numeric, sort_orders, sort_text},
    format::{display_body_weight, format_us_date, yes_no},
    loading::{Load, LoadState, load_error},
    models::{
        AthleteAnswer, AthleteChoice, AthleteQuery, AthleteSearchQuery, AthleteSearchResponse,
        LifterChoice, LiftingResult, attempt,
    },
    reference_table::position_in,
    ui::{DataPage, DataStatus, RowsTable, SortSelect, StatusTone, TableSkeleton},
};
use crate::utils::api::{queries, query_with};
use anyhow::Result;
use js_sys::Date;
use leptos::prelude::*;
use leptos_router::components::A;

const SEARCH_YEARS: u32 = 20;

fn search_date_range() -> (String, String) {
    let start = Date::new_0();
    start.set_full_year(start.get_full_year() - SEARCH_YEARS);

    let end = Date::new_0();

    (format_date(&start), format_date(&end))
}

fn format_date(date: &Date) -> String {
    format!(
        "{:04}-{:02}-{:02}",
        date.get_full_year(),
        date.get_month() + 1,
        date.get_date(),
    )
}

sort_orders!(ResultSort {
    DateDesc => ("date_desc", "Date: newest first"),
    DateAsc => ("date_asc", "Date: oldest first"),
    TotalDesc => ("total_desc", "Total: high to low"),
    TotalAsc => ("total_asc", "Total: low to high"),
});

fn results_count(count: f64) -> String {
    if count == 1.0 {
        "1 Result".to_owned()
    } else {
        format!("{count} Results")
    }
}

fn lifter_choice_text(choice: &LifterChoice) -> String {
    let mut parts = vec![choice.lifter.name.clone()];
    if !choice.lifter.label.is_empty() {
        parts.push(choice.lifter.label.clone());
    }
    parts.push(results_count(choice.results));
    if !choice.latest_date.is_empty() {
        parts.push(format!("Latest {}", format_us_date(&choice.latest_date)));
    }
    parts.join(" · ")
}

#[derive(Debug)]
enum ResultsAnswer {
    Empty {
        query: String,
        suggestions: Vec<String>,
        cut: bool,
    },
    Athlete {
        name: String,
        label: String,
        rows: Vec<LiftingResult>,
        truncated: bool,
        suggestions: Vec<String>,
    },
    Lifters {
        name: String,
        searched: String,
        lifters: Vec<LifterChoice>,
        other_results: f64,
    },
    Choose {
        query: String,
        names: Vec<String>,
        more_than_shown: bool,
    },
}

fn empty_message(query: &str, cut: bool) -> String {
    if cut {
        format!(
            "Too many names contain {query} to search them all, and none searched has results. Type more of the name."
        )
    } else {
        format!("No results found for {query}.")
    }
}

fn results_answer(query: &str, response: AthleteSearchResponse) -> ResultsAnswer {
    let AthleteSearchResponse {
        suggestions,
        results,
        truncated,
        choice,
    } = response;
    match choice {
        Some(AthleteChoice::Athlete { name }) => ResultsAnswer::Athlete {
            name,
            label: String::new(),
            rows: results,
            truncated,
            suggestions,
        },
        Some(AthleteChoice::Ambiguous { names, truncated }) => ResultsAnswer::Choose {
            query: query.to_owned(),
            names,
            more_than_shown: truncated,
        },
        Some(AthleteChoice::None) | None => ResultsAnswer::Empty {
            query: query.to_owned(),
            suggestions,
            cut: truncated,
        },
    }
}

fn athlete_answer(query: &AthleteQuery, answer: AthleteAnswer) -> Result<Option<ResultsAnswer>> {
    match answer {
        AthleteAnswer::Choose {
            name,
            lifters,
            other_results,
        } => Ok(Some(ResultsAnswer::Lifters {
            name,
            searched: query.name.clone(),
            lifters,
            other_results,
        })),
        AthleteAnswer::Results { lifter, json } => {
            let rows: Vec<LiftingResult> = serde_json::from_str(&json)?;
            if rows.is_empty() && lifter.is_none() && !query.names_one_lifter() {
                return Ok(None);
            }
            let (name, label) = match lifter {
                Some(lifter) => (lifter.name, lifter.label),
                None => (
                    rows.first()
                        .map_or_else(|| query.name.clone(), |row| row.name.clone()),
                    String::new(),
                ),
            };
            Ok(Some(ResultsAnswer::Athlete {
                name,
                label,
                rows,
                truncated: false,
                suggestions: Vec::new(),
            }))
        }
    }
}

async fn search_answer(name: String) -> Result<ResultsAnswer> {
    let (start_date, end_date) = search_date_range();
    let search = AthleteSearchQuery::between(name, start_date, end_date);
    query_with::<AthleteSearchResponse, _>(queries::SEARCH, &search)
        .await
        .map(|response| results_answer(&search.query, response))
}

#[component]
pub fn Results() -> impl IntoView {
    let athlete = query_param("athlete");
    let lifter = query_param("lifter");
    let membership = query_param("membership");
    let other = query_param("other");
    let request = Memo::new(move |_| {
        let athlete = athlete.get();
        (!athlete.is_empty()).then(|| AthleteQuery {
            name: athlete,
            lifter: chosen(lifter.get()),
            membership: chosen(membership.get()),
            other: other.get() == "1",
        })
    });
    let narrowed = Memo::new(move |_| {
        request.with(|query| query.as_ref().is_some_and(AthleteQuery::names_one_lifter))
    });
    let (name, set_name) = signal(athlete.get_untracked());
    Effect::new(move |previous: Option<()>| {
        let athlete = athlete.get();
        if previous.is_some() {
            set_name.set(athlete);
        }
    });
    let (sort, set_sort) = signal(ResultSort::DateDesc);

    let results = Load::new(
        move || request.get(),
        |query| async move {
            let answer = query_with::<AthleteAnswer, _>(queries::ATHLETE, &query).await?;
            match athlete_answer(&query, answer)? {
                Some(shown) => Ok(shown),
                None => search_answer(query.name).await,
            }
        },
    );

    view! {
        <DataPage page=catalog::RESULTS>
            <ResultsSearchForm name set_name current=athlete narrowed search_again=Callback::new(move |()| results.retry()) />

            {move || results.with(|state| match state {
                LoadState::Idle => view! { <DataStatus message="Enter an athlete name to search." /> }.into_any(),
                LoadState::Loading => view! { <TableSkeleton columns=14 /> }.into_any(),
                LoadState::Failed(error) => load_error("results", error, move || results.retry()),
                LoadState::Ready(ResultsAnswer::Empty { query, suggestions, cut }) => view! {
                    <DataStatus message=empty_message(query, *cut) tone=StatusTone::Announced />
                    <Suggestions names=suggestions.clone() />
                }
                .into_any(),
                LoadState::Ready(ResultsAnswer::Choose { query, names, more_than_shown }) => {
                    let message = if *more_than_shown {
                        format!("No athlete is named {query} exactly, and many names contain it. Pick one, or type more of the name.")
                    } else {
                        format!("No athlete is named {query} exactly. Pick one of the athletes whose name contains it.")
                    };
                    view! {
                        <DataStatus message tone=StatusTone::Announced />
                        <div class="wrapped-choices" role="group" aria-label="Matching athletes">
                            {names.clone().into_iter().map(|name| view! { <A href=results_url(&name)>{name}</A> }).collect_view()}
                        </div>
                    }
                    .into_any()
                }
                LoadState::Ready(ResultsAnswer::Lifters { name, searched, lifters, other_results }) => {
                    let message = format!("Pick which {name} you mean.");
                    let other_url = other_results_url(searched);
                    let other = (*other_results > 0.0).then(|| {
                        let text = format!("Other Results For This Name · {}", results_count(*other_results));
                        view! { <A href=other_url>{text}</A> }
                    });
                    let choices = lifters
                        .iter()
                        .map(|choice| (lifter_url(searched, &choice.lifter.id), lifter_choice_text(choice)))
                        .collect::<Vec<_>>();
                    view! {
                        <DataStatus message tone=StatusTone::Announced />
                        <div class="wrapped-choices" role="group" aria-label="Lifters with this name">
                            {choices.into_iter().map(|(href, text)| view! { <A href=href>{text}</A> }).collect_view()}
                            {other}
                        </div>
                    }
                    .into_any()
                }
                LoadState::Ready(ResultsAnswer::Athlete { name, label, rows, truncated, suggestions }) => view! {
                    <ResultsTable name=name.clone() label=label.clone() rows=rows.clone() truncated=*truncated suggestions=suggestions.clone() sort set_sort />
                }
                .into_any(),
            })}
        </DataPage>
    }
}

#[component]
fn ResultsSearchForm(
    name: ReadSignal<String>,
    set_name: WriteSignal<String>,
    current: Memo<String>,
    narrowed: Memo<bool>,
    search_again: Callback<()>,
) -> impl IntoView {
    let page = use_page_address("/results");
    view! {
        <form class="result-search" on:submit=move |event| {
            event.prevent_default();
            let athlete = name.get();
            if athlete.trim().is_empty() {
                return;
            }
            if athlete.trim() == current.get_untracked() && !narrowed.get_untracked() {
                search_again.run(());
            } else {
                page.show(&[("athlete", &athlete)], HistoryEntry::Push);
            }
        }>
            <AthleteAutocomplete value=name set_value=set_name input_id="results-athlete" />
            <button class="data-search-button" type="submit">"Search"</button>
        </form>
    }
}

#[component]
fn Suggestions(names: Vec<String>) -> impl IntoView {
    (!names.is_empty()).then(move || {
        let links = names
            .into_iter()
            .enumerate()
            .map(|(index, name)| {
                view! {
                    {(index > 0).then_some(", ")}
                    <A href=results_url(&name)>{name}</A>
                }
            })
            .collect_view();
        view! { <DataStatus>"Try: " {links}</DataStatus> }
    })
}

const RESULT_HEADERS: &[&str] = &[
    "Date",
    "Meet",
    "Division",
    "Bodyweight",
    "S1",
    "S2",
    "S3",
    "Best snatch",
    "C&J 1",
    "C&J 2",
    "C&J 3",
    "Best C&J",
    "Total",
    "Adaptive",
];

fn result_row(row: &LiftingResult) -> AnyView {
    view! { <tr><td>{format_us_date(&row.date)}</td><td>{row.meet.clone()}</td><td>{row.age.clone()}</td><td>{display_body_weight(row.body_weight)}</td><td>{attempt(row.snatch1)}</td><td>{attempt(row.snatch2)}</td><td>{attempt(row.snatch3)}</td><td>{row.snatch_best}</td><td>{attempt(row.cj1)}</td><td>{attempt(row.cj2)}</td><td>{attempt(row.cj3)}</td><td>{row.cj_best}</td><td>{row.total}</td><td>{yes_no(row.adaptive)}</td></tr> }.into_any()
}

#[component]
fn ResultsTable(
    name: String,
    label: String,
    rows: Vec<LiftingResult>,
    truncated: bool,
    suggestions: Vec<String>,
    sort: ReadSignal<ResultSort>,
    set_sort: WriteSignal<ResultSort>,
) -> impl IntoView {
    let truncated = truncated.then(|| {
        view! {
            <DataStatus message="More results match than one search shows; these are the most recent. Type more of the name to narrow it." />
        }
    });
    let results = StoredValue::new(rows);
    let order = Memo::new(move |_| {
        let order = sort.get();
        results.with_value(|results| {
            let mut rows = results.iter().collect::<Vec<_>>();
            match order {
                ResultSort::DateAsc => {
                    sort_text(&mut rows, |row| &row.date, SortDirection::Ascending)
                }
                ResultSort::TotalDesc => {
                    sort_numeric(&mut rows, |row| row.total, SortDirection::Descending)
                }
                ResultSort::TotalAsc => {
                    sort_numeric(&mut rows, |row| row.total, SortDirection::Ascending)
                }
                ResultSort::DateDesc => {
                    sort_text(&mut rows, |row| &row.date, SortDirection::Descending)
                }
            }
            rows.into_iter()
                .map(|row| position_in(results, row))
                .collect::<Vec<_>>()
        })
    });

    view! {
        <DataStatus>"Results for " <strong>{name}</strong> {(!label.is_empty()).then(|| format!(" · {label}"))}</DataStatus>
        <Suggestions names=suggestions />
        {truncated}
        <div class="data-filters">
            <SortSelect<ResultSort> sort=sort on_sort=move |order: ResultSort| set_sort.set(order) />
        </div>
        <RowsTable headers=RESULT_HEADERS rows=results order row=result_row empty_message="No results were found for this athlete." />
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{wire, wire_fixture};

    fn lookup(name: &str) -> AthleteQuery {
        AthleteQuery {
            name: name.to_owned(),
            ..AthleteQuery::default()
        }
    }

    #[test]
    fn a_shared_name_offers_its_lifters_with_their_labels() {
        let answer: AthleteAnswer = serde_json::from_str(
            r#"{"kind":"choose","name":"Taylor Johnson","lifters":[{"id":"24655","name":"Taylor Johnson","label":"Age 18 · Barbell Club","results":2,"latest_date":"2025-06-01"}],"other_results":1}"#,
        )
        .unwrap();
        let Ok(Some(ResultsAnswer::Lifters {
            searched,
            lifters,
            other_results,
            ..
        })) = athlete_answer(&lookup("taylor  johnson"), answer)
        else {
            panic!("a shared name is a choice");
        };
        assert_eq!(searched, "taylor  johnson");
        assert_eq!(
            lifter_choice_text(&lifters[0]),
            "Taylor Johnson · Age 18 · Barbell Club · 2 Results · Latest June 1, 2025"
        );
        assert_eq!(other_results, 1.0);
    }

    #[test]
    fn one_lifters_results_show_under_their_name_and_label() {
        let answer: AthleteAnswer = serde_json::from_str(
            r#"{"kind":"results","lifter":{"id":"20730","name":"Taylor Johnson","label":"Age 37"},"json":"[{\"name\":\"Taylor Johnson\",\"lifter_id\":\"20730\",\"meet\":\"Open\",\"date\":\"2016-03-19\",\"age\":\"Open\",\"body_weight\":84.0,\"snatch1\":70.0,\"snatch2\":0.0,\"snatch3\":0.0,\"snatch_best\":70.0,\"cj1\":93.0,\"cj2\":0.0,\"cj3\":0.0,\"cj_best\":93.0,\"total\":163.0,\"adaptive\":false}]","prs":{}}"#,
        )
        .unwrap();
        let Ok(Some(ResultsAnswer::Athlete {
            name, label, rows, ..
        })) = athlete_answer(&lookup("taylor johnson"), answer)
        else {
            panic!("one lifter is their results");
        };
        assert_eq!(
            (name.as_str(), label.as_str()),
            ("Taylor Johnson", "Age 37")
        );
        assert_eq!(rows[0].lifter_id.as_deref(), Some("20730"));
    }

    #[test]
    fn a_name_with_no_results_falls_back_to_the_search_unless_a_lifter_was_asked_for() {
        let empty = || -> AthleteAnswer {
            serde_json::from_str(r#"{"kind":"results","lifter":null,"json":"[]"}"#).unwrap()
        };
        assert!(matches!(
            athlete_answer(&lookup("Smith"), empty()),
            Ok(None)
        ));
        let others = AthleteQuery {
            other: true,
            ..lookup("Smith")
        };
        assert!(matches!(
            athlete_answer(&others, empty()),
            Ok(Some(ResultsAnswer::Athlete { .. }))
        ));
    }

    fn search_answer(choice: Option<AthleteChoice>, truncated: bool) -> AthleteSearchResponse {
        AthleteSearchResponse {
            suggestions: vec!["Ann Lee".to_owned()],
            results: Vec::new(),
            truncated,
            choice,
        }
    }

    #[test]
    fn a_search_shows_the_athlete_the_server_chose_with_every_row() {
        let answers: Vec<AthleteSearchResponse> =
            wire::read(queries::SEARCH, wire_fixture!("results.search"));
        let ResultsAnswer::Athlete { name, rows, .. } =
            results_answer("avery fixture", answers[0].clone())
        else {
            panic!("expected one athlete");
        };
        assert_eq!((name.as_str(), rows.len()), ("Avery Fixture", 1));
    }

    #[test]
    fn several_athletes_are_offered_as_the_server_lists_them() {
        let sent = ["Zoe", "Yan", "Xi", "Wes", "Val", "Uma", "Tom", "Sam", "Rae"]
            .map(str::to_owned)
            .to_vec();
        for cut in [false, true] {
            let choice = AthleteChoice::Ambiguous {
                names: sent.clone(),
                truncated: cut,
            };
            let ResultsAnswer::Choose {
                names,
                more_than_shown,
                ..
            } = results_answer("a", search_answer(Some(choice), !cut))
            else {
                panic!("several athletes must not be shown as one history");
            };
            assert_eq!(names, sent);
            assert_eq!(more_than_shown, cut);
        }
    }

    #[test]
    fn no_athlete_is_an_empty_answer_with_suggestions() {
        let ResultsAnswer::Empty {
            query,
            suggestions,
            cut,
        } = results_answer("zzqx", search_answer(Some(AthleteChoice::None), false))
        else {
            panic!("expected an empty answer");
        };
        assert_eq!(query, "zzqx");
        assert_eq!(suggestions, ["Ann Lee"]);
        assert!(!cut);
        assert_eq!(empty_message("zzqx", cut), "No results found for zzqx.");
    }

    #[test]
    fn a_cut_empty_answer_asks_to_narrow_the_search() {
        let ResultsAnswer::Empty { query, cut, .. } =
            results_answer("an", search_answer(Some(AthleteChoice::None), true))
        else {
            panic!("expected an empty answer");
        };
        assert!(cut);
        let message = empty_message(&query, cut);
        assert!(message.contains("Type more of the name"), "{message}");
        assert!(!message.starts_with("No results found"), "{message}");
    }

    #[test]
    fn every_sort_order_in_the_menu_is_one_the_table_sorts_by() {
        crate::shared::filters::assert_each_sort_order_parses_to_itself::<ResultSort>();
    }
}
