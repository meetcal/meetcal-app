use crate::routes::catalog;
use crate::shared::{
    address::{draft_of, query_param, use_page_address},
    format::{NO_VALUE, recorded_or_dash, us_date},
    loading::{Load, LoadState, load_error, load_query},
    ui::{
        ChoiceSelect, DataMetric, DataPage, DataStatus, DataTable, EmptyTableRow, FilterSelect,
        LabeledOptions, TableSkeleton,
    },
};
use crate::utils::api::{actions, premium_action, queries};
use crate::utils::text::slug;
use leptos::prelude::*;
use meetcal_wire::answers::{EliteAnswer, EliteRow, ShownRanking};
use meetcal_wire::elite::{ByList, EliteList, Method};
use meetcal_wire::format::capitalized;
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
struct EliteQuery {
    wso: String,
    from: String,
    to: String,
}

fn calendar_year(year: u32) -> (String, String) {
    (format!("{year:04}-01-01"), format!("{year:04}-12-31"))
}

fn this_year() -> (String, String) {
    calendar_year(js_sys::Date::new_0().get_full_year())
}

const YOUTH_MAX_AGE: u32 = 17;
const JUNIOR_MAX_AGE: u32 = 20;
const MASTERS_MIN_AGE: u32 = 35;

fn group_help() -> String {
    format!(
        "Youth {YOUTH_MAX_AGE} and under, Junior {}–{JUNIOR_MAX_AGE}, Senior {}–{}, Masters {MASTERS_MIN_AGE} and over, by weightlifting age in the result’s year.",
        YOUTH_MAX_AGE + 1,
        JUNIOR_MAX_AGE + 1,
        MASTERS_MIN_AGE - 1,
    )
}

#[component]
pub fn WsoElite() -> impl IntoView {
    let page = use_page_address(catalog::WSO_ELITE);
    let wso_in_address = query_param("wso");
    let from_in_address = query_param("from");
    let to_in_address = query_param("to");
    let request = Memo::new(move |_| {
        elite_request(
            &wso_in_address.get(),
            &from_in_address.get(),
            &to_in_address.get(),
            this_year(),
        )
    });
    let methods = RwSignal::new(ByList::each(EliteList::default_method));
    let wsos = load_query(queries::REGISTRATION_WSOS);
    let answer = Load::new(
        move || request.get(),
        |request| async move { premium_action(actions::WSO_ELITE, &request).await },
    );

    view! {
        <DataPage
            page=catalog::WSO_ELITE
        >
            {move || wsos.with(|state| match state {
                LoadState::Ready(wsos) => view! {
                    <EliteForm
                        wsos=wsos.clone()
                        shown=request
                        submit=Callback::new(move |query: EliteQuery| {
                            page.ask(
                                answer,
                                &query,
                                &[("wso", &query.wso), ("from", &query.from), ("to", &query.to)],
                            );
                        })
                        methods
                    />
                }.into_any(),
                LoadState::Failed(error) => load_error("WSOs", error, move || wsos.retry()),
                LoadState::Idle | LoadState::Loading => view! { <DataStatus message="Loading WSOs…" /> }.into_any(),
            })}
            <p class="data-help">
                "An athlete counts for the WSO named on their most recent meet registration that names one; every USAW result of theirs in the range counts. "
                {group_help()}
                " % of A uses the A standard for the class the bodyweight falls in today (Masters against Senior); Q-masters is Q-points times Huebner’s 2025 age factor."
            </p>
            {move || answer.with(|state| match state {
                    LoadState::Idle => view! { <DataStatus message="Choose a WSO to view its elite athletes." /> }.into_any(),
                    LoadState::Loading => view! { <DataStatus message="Ranking the WSO’s athletes… this can take up to a minute." /><TableSkeleton columns=10 /> }.into_any(),
                    LoadState::Failed(error) => load_error("the elite lists", error, move || answer.retry()),
                    LoadState::Ready(answer) => methods.with(|methods| elite_lists(answer, methods)),
            })}
        </DataPage>
    }
}

fn is_calendar_date_text(value: &str) -> bool {
    value.len() == 10
        && value.bytes().enumerate().all(|(index, byte)| {
            if index == 4 || index == 7 {
                byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
}

fn elite_request(
    wso: &str,
    from: &str,
    to: &str,
    default_range: (String, String),
) -> Option<EliteQuery> {
    if wso.is_empty() {
        return None;
    }
    let (default_from, default_to) = default_range;
    Some(EliteQuery {
        wso: wso.to_owned(),
        from: if is_calendar_date_text(from) {
            from.to_owned()
        } else {
            default_from
        },
        to: if is_calendar_date_text(to) {
            to.to_owned()
        } else {
            default_to
        },
    })
}

fn elite_fields(shown: Option<&EliteQuery>, default_range: (String, String)) -> EliteQuery {
    shown.cloned().unwrap_or_else(|| {
        let (from, to) = default_range;
        EliteQuery {
            wso: String::new(),
            from,
            to,
        }
    })
}

#[component]
fn EliteForm(
    wsos: Vec<String>,
    shown: Memo<Option<EliteQuery>>,
    submit: Callback<EliteQuery>,
    methods: RwSignal<ByList<Method>>,
) -> impl IntoView {
    let fields = draft_of(move || shown.with(|shown| elite_fields(shown.as_ref(), this_year())));

    let pickers = EliteList::ALL
        .into_iter()
        .map(|list| {
            let options = list
                .methods()
                .iter()
                .map(|method| (method.value().to_owned(), list.method_label(*method).to_owned()))
                .collect();
            view! {
                <ChoiceSelect
                    label=format!("{} Score", list.label())
                    selected=Signal::derive(move || methods.with(|methods| methods.of(list).value().to_owned()))
                    on_choose=move |value: String| {
                        if let Some(method) = Method::parse(&value) {
                            methods.update(|methods| methods.set(list, method));
                        }
                    }
                >
                    <LabeledOptions options selected=list.default_method().value().to_owned() />
                </ChoiceSelect>
            }
        })
        .collect_view();

    view! {
        <form class="data-query-form" on:submit=move |event| {
            event.prevent_default();
            let query = fields.get_untracked();
            if !query.wso.is_empty() {
                submit.run(query);
            }
        }>
            <div class="data-filters">
                <FilterSelect label="WSO" placeholder="Choose a WSO" values=wsos selected=Signal::derive(move || fields.with(|fields| fields.wso.clone())) wide=true on_select=move |wso| fields.update(|fields| fields.wso = wso) />
            </div>
            <label>"From"<input class="data-filter" type="date" required=true prop:value=move || fields.with(|fields| fields.from.clone()) on:input=move |event| fields.update(|fields| fields.from = event_target_value(&event)) /></label>
            <label>"To"<input class="data-filter" type="date" required=true prop:value=move || fields.with(|fields| fields.to.clone()) on:input=move |event| fields.update(|fields| fields.to = event_target_value(&event)) /></label>
            <button class="data-search-button" type="submit">"View Elite Lists"</button>
        </form>
        <div class="data-query-form elite-scores">{pickers}</div>
    }
}

fn elite_lists(answer: &EliteAnswer, methods: &ByList<Method>) -> AnyView {
    let shown = answer.rankings.shown(methods);
    let csv = elite_csv(&shown);
    let href = format!(
        "data:text/csv;charset=utf-8,{}",
        String::from(js_sys::encode_uri_component(&csv))
    );
    let file = format!(
        "{}-elite-{}-to-{}.csv",
        file_slug(&answer.wso),
        answer.from,
        answer.to
    );
    let sections = shown
        .iter()
        .map(|(list, method, ranking)| {
            let heading = format!("{} — {}", list.label(), list.method_label(*method));
            let tables = match ranking {
                Some(ranking) => view! {
                    <h3 class="elite-gender">"Women"</h3>
                    {elite_table(&ranking.women, *method)}
                    <h3 class="elite-gender">"Men"</h3>
                    {elite_table(&ranking.men, *method)}
                }
                .into_any(),
                None => view! { <DataStatus message=SCORE_NOT_IN_ANSWER /> }.into_any(),
            };
            view! {
                <h2 class="data-section-title">{heading}</h2>
                {tables}
            }
        })
        .collect_view();
    view! {
        <div class="data-metric-grid">
            <DataMetric label="WSO Athletes" value=answer.members.to_string() />
            <DataMetric label="Range" value=format!("{} – {}", us_date(&answer.from), us_date(&answer.to)) />
        </div>
        <p><a class="data-retry-button elite-download" href=href download=file>"Download CSV"</a></p>
        {sections}
    }
    .into_any()
}

const SCORE_NOT_IN_ANSWER: &str = "This score isn’t available for this list right now.";

const COLUMNS: usize = 10;

fn a_standard_cell(row: &EliteRow) -> String {
    match (&row.weight_class, row.standard_a) {
        (Some(class), Some(standard)) => format!("{standard} ({class})"),
        _ => NO_VALUE.to_owned(),
    }
}

fn elite_table(rows: &[EliteRow], method: Method) -> AnyView {
    let body = rows
        .iter()
        .zip(1..)
        .map(|(row, rank)| {
            let standard = a_standard_cell(row);
            view! {
                <tr>
                    <td>{rank}</td>
                    <td>{row.name.clone()}</td>
                    <td>{format!("{} ({})", capitalized(&row.group), row.age)}</td>
                    <td>{recorded_or_dash(row.body_weight)}</td>
                    <td>{row.snatch_best}</td>
                    <td>{row.cj_best}</td>
                    <td>{row.total}</td>
                    <td><strong>{method.score(row.score)}</strong></td>
                    <td>{standard}</td>
                    <td>{format!("{} · {}", us_date(&row.date), row.meet)}</td>
                </tr>
            }
        })
        .collect_view();
    let empty = rows
        .is_empty()
        .then(|| view! { <EmptyTableRow columns=COLUMNS message="No results in this range." /> });
    view! {
        <DataTable>
            <thead><tr><th>"Rank"</th><th>"Athlete"</th><th>"Group (Age)"</th><th>"BW"</th><th>"Snatch"</th><th>"C&J"</th><th>"Total"</th><th>"Score"</th><th>"A Standard"</th><th>"Result"</th></tr></thead>
            <tbody>{empty}{body}</tbody>
        </DataTable>
    }
    .into_any()
}

fn file_slug(value: &str) -> String {
    let slug = slug(value);
    if slug.is_empty() {
        "wso".to_owned()
    } else {
        slug
    }
}

fn csv_cell(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

fn elite_csv(shown: &[ShownRanking<'_>]) -> String {
    let mut lines = vec![
        "list,gender,rank,athlete,group,age,body_weight,snatch,cj,total,method,score,weight_class,standard_a,date,meet"
            .to_owned(),
    ];
    for (list, method, ranking) in shown {
        let Some(ranking) = ranking else {
            continue;
        };
        for (gender, rows) in [("women", &ranking.women), ("men", &ranking.men)] {
            for (rank, row) in (1..).zip(rows) {
                let cells = [
                    list.key().to_owned(),
                    gender.to_owned(),
                    rank.to_string(),
                    row.name.clone(),
                    row.group.clone(),
                    row.age.to_string(),
                    row.body_weight.to_string(),
                    row.snatch_best.to_string(),
                    row.cj_best.to_string(),
                    row.total.to_string(),
                    method.value().to_owned(),
                    format!("{:.2}", row.score),
                    row.weight_class.as_deref().unwrap_or_default().to_owned(),
                    row.standard_a
                        .map(|value| value.to_string())
                        .unwrap_or_default(),
                    row.date.clone(),
                    row.meet.clone(),
                ];
                lines.push(
                    cells
                        .iter()
                        .map(|cell| csv_cell(cell))
                        .collect::<Vec<_>>()
                        .join(","),
                );
            }
        }
    }
    lines.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::sources::server_constant;
    use meetcal_wire::answers::{EliteRanking, RankingsByMethod};

    #[test]
    fn the_age_groups_are_the_servers() {
        let server = include_str!("../../../../convex/lib/elite.ts");
        for (name, age) in [
            ("YOUTH_MAX_AGE", YOUTH_MAX_AGE),
            ("JUNIOR_MAX_AGE", JUNIOR_MAX_AGE),
            ("MASTERS_MIN_AGE", MASTERS_MIN_AGE),
        ] {
            assert_eq!(server_constant(server, name), f64::from(age), "{name}");
        }
        assert_eq!(
            group_help(),
            "Youth 17 and under, Junior 18–20, Senior 21–34, Masters 35 and over, by weightlifting age in the result’s year."
        );
    }

    #[test]
    fn a_calendar_year_runs_from_new_years_day_to_new_years_eve() {
        assert_eq!(
            calendar_year(2026),
            ("2026-01-01".to_owned(), "2026-12-31".to_owned())
        );
    }

    fn row(name: &str, score: f64) -> EliteRow {
        EliteRow {
            name: name.to_owned(),
            date: "2025-03-01".to_owned(),
            meet: "Spring Open, Raleigh".to_owned(),
            division: "Open Women's 63kg".to_owned(),
            group: "senior".to_owned(),
            age: 26,
            body_weight: 62.4,
            snatch_best: 90.0,
            cj_best: 110.0,
            total: 200.0,
            score,
            weight_class: Some("63kg".into()),
            standard_a: Some(200.0),
        }
    }

    fn ranking(women: Vec<EliteRow>) -> EliteRanking {
        EliteRanking { men: vec![], women }
    }

    fn rankings() -> ByList<RankingsByMethod> {
        let only = |method, women| RankingsByMethod::from_iter([(method, ranking(women))]);
        ByList {
            overall: RankingsByMethod::from_iter([
                (Method::PercentA, ranking(vec![row("Ada", 100.0)])),
                (Method::Sinclair, ranking(vec![row("Ada", 262.1)])),
            ]),
            youth: only(Method::PercentA, vec![]),
            junior: only(Method::PercentA, vec![]),
            senior: only(Method::Sinclair, vec![row("Ada \"Lift\"", 251.236)]),
            masters: only(Method::Qmasters, vec![]),
        }
    }

    #[test]
    fn the_a_standard_cell_shows_the_class_as_every_other_table_does() {
        let mut open = row("Clair Callahan", 76.8);
        open.weight_class = Some("+86kg".into());
        open.standard_a = Some(237.0);
        assert_eq!(a_standard_cell(&open), "237 (86+kg)");
        assert_eq!(a_standard_cell(&row("Ada", 100.0)), "200 (63kg)");
        let mut unscored = row("Mahassen Paiva", 283.79);
        unscored.weight_class = None;
        assert_eq!(a_standard_cell(&unscored), NO_VALUE);
        let mut no_standard = row("Bea", 90.0);
        no_standard.standard_a = None;
        assert_eq!(a_standard_cell(&no_standard), NO_VALUE);
    }

    #[test]
    fn an_address_names_the_elite_lists_it_opens() {
        let last = || ("2025-01-01".to_owned(), "2025-12-31".to_owned());
        assert_eq!(elite_request("", "2024-01-01", "2024-12-31", last()), None);
        assert_eq!(
            elite_request("Carolina", "2024-02-01", "2024-11-30", last()),
            Some(EliteQuery {
                wso: "Carolina".to_owned(),
                from: "2024-02-01".to_owned(),
                to: "2024-11-30".to_owned()
            })
        );
        assert_eq!(
            elite_request("Carolina", "", "yesterday", last()),
            Some(EliteQuery {
                wso: "Carolina".to_owned(),
                from: "2025-01-01".to_owned(),
                to: "2025-12-31".to_owned()
            })
        );
    }

    #[test]
    fn sends_only_the_wso_and_range() {
        let query = EliteQuery {
            wso: "Carolina".to_owned(),
            from: "2025-01-01".to_owned(),
            to: "2025-12-31".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(query).unwrap(),
            serde_json::json!({ "wso": "Carolina", "from": "2025-01-01", "to": "2025-12-31" })
        );
    }

    #[test]
    fn shows_each_list_by_its_picked_method() {
        let rankings = rankings();
        let mut methods = ByList::each(EliteList::default_method);
        let women = |list: &ShownRanking<'_>| list.2.map(|ranking| ranking.women.clone());
        assert_eq!(women(&rankings.shown(&methods)[0]).unwrap()[0].score, 100.0);
        methods.set(EliteList::Overall, Method::Sinclair);
        let shown = rankings.shown(&methods);
        assert_eq!(
            (shown[0].1, women(&shown[0]).unwrap()[0].score),
            (Method::Sinclair, 262.1)
        );
    }

    #[test]
    fn a_picked_method_the_answer_lacks_is_missing_not_an_empty_ranking() {
        let rankings = rankings();
        let mut methods = ByList::each(EliteList::default_method);
        methods.set(EliteList::Overall, Method::Qpoints);
        let shown = rankings.shown(&methods);
        assert_eq!(shown[0].2, None);
        assert_eq!(shown[1].2, Some(&ranking(vec![])));
        assert_eq!(elite_csv(&shown).lines().count(), 1);
    }

    #[test]
    fn writes_the_shown_lists_to_one_csv_quoting_where_needed() {
        let rankings = rankings();
        let mut methods = ByList::each(EliteList::default_method);
        methods.set(EliteList::Senior, Method::Sinclair);
        let csv = elite_csv(&rankings.shown(&methods));
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].starts_with("list,gender,rank,athlete"));
        assert_eq!(
            lines[1],
            "overall,women,1,Ada,senior,26,62.4,90,110,200,percentA,100.00,63kg,200,2025-03-01,\"Spring Open, Raleigh\""
        );
        assert!(lines[2].starts_with("senior,women,1,\"Ada \"\"Lift\"\"\",senior,26,"));
        assert!(lines[2].contains(",sinclair,251.24,"));
    }

    #[test]
    fn a_csv_is_named_after_its_wso() {
        assert_eq!(
            file_slug("California North Central"),
            "california-north-central"
        );
        assert_eq!(file_slug("  "), "wso");
    }
}
