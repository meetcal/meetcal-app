use std::collections::{BTreeMap, HashSet};

use anyhow::{Result, bail};
use clap::Parser;
use comfy_table::Table;
use serde::Deserialize;
use serde_json::json;

use crate::types::lifting_results::LiftingResults;
use crate::utils::backend::{CONCURRENT_READS, FunctionError, in_order, queries, query};
use crate::utils::format::{NO_VALUE, date_range, us_date};
use crate::utils::lifters::counted_key;
use crate::utils::meet_names::{editions_by_year, equivalent_meets};
use crate::utils::output::{self, Report};

pub(crate) const ATTENDANCE_BATCH: usize = 8;
pub(crate) const MAX_MATCHES: usize = 80;
#[derive(Parser)]
#[command(
    name = "attendance",
    after_help = r#"Examples:
  meetcal attendance ohio wso
  meetcal attendance virus finals
  meetcal attendance national championships --exclude junior --exclude youth --exclude masters"#
)]
#[command(
    about = "Show how many took part in a meet year after year. Its name can change between years, so give the words it always has: every meet whose name contains all of them (ignoring the year, \"The\" and punctuation) counts as an edition. Both registrations and results are counted, so a meet whose results are not in yet still shows its entries"
)]
pub struct AttendanceArgs {
    #[arg(help = "Words every edition's name contains")]
    #[arg(required = true)]
    pub words: Vec<String>,

    #[arg(help = "Leave out meets whose name contains this text (repeatable)")]
    #[arg(long, short = 'x')]
    pub exclude: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Edition {
    pub(crate) meet: String,
    pub(crate) lifters: usize,
    pub(crate) registrations: usize,
    pub(crate) first_date: Option<String>,
    pub(crate) last_date: Option<String>,
    pub(crate) start_date: Option<String>,
    pub(crate) end_date: Option<String>,
    pub(crate) status: Option<String>,
    #[serde(default)]
    pub(crate) results_titles: Vec<String>,
}

impl Edition {
    pub(crate) fn year(&self) -> Option<String> {
        self.first_date
            .as_deref()
            .or(self.start_date.as_deref())
            .and_then(|date| date.get(..4))
            .map(str::to_string)
            .or_else(|| year_in_name(&self.meet))
    }
}

fn year_in_name(meet: &str) -> Option<String> {
    meet.split(|c: char| !c.is_ascii_digit())
        .find(|part| part.len() == 4 && (1950..=2100).contains(&part.parse::<i32>().unwrap_or(0)))
        .map(str::to_string)
}

#[derive(Debug, Deserialize)]
pub(crate) struct MatchingNames {
    pub(crate) meets: Vec<String>,
    pub(crate) count: usize,
}

fn given(values: &[String]) -> Vec<&str> {
    values
        .iter()
        .map(String::as_str)
        .filter(|value| !value.trim().is_empty())
        .collect()
}

pub async fn run(args: AttendanceArgs) -> Result<()> {
    let search = args.words.join(" ");
    let words = given(&args.words);
    if words.is_empty() {
        bail!("Give a word every edition's name contains, such as `meetcal attendance ohio wso`.");
    }
    let found: MatchingNames = query(
        queries::MEET_NAMES_MATCHING,
        &json!({ "words": words, "exclude": given(&args.exclude) }),
    )
    .await?;
    if found.count == 0 {
        bail!("No meet names contain \"{search}\". Try fewer or shorter words.");
    }
    if found.count > MAX_MATCHES {
        bail!(
            "{} meets contain \"{search}\"; add words or --exclude to narrow it (at most {MAX_MATCHES}).",
            found.count
        );
    }
    let matched = found.meets;

    let answers = answers_for(&matched, |batch| async move {
        query::<Vec<Edition>, _>(queries::MEET_ATTENDANCE, &json!({ "meets": batch })).await
    })
    .await?;
    let answered: Vec<Edition> = answers.into_iter().flatten().collect();
    let reads = answered
        .iter()
        .filter(|edition| edition.spans_years())
        .map(|edition| {
            let meet = edition.meet.clone();
            async move {
                query::<Vec<LiftingResults>, _>(queries::MEET_RESULTS, &json!({ "meet": meet }))
                    .await
            }
        });
    let mut yearly_rows = in_order(CONCURRENT_READS, reads).await?.into_iter();
    let mut editions: Vec<Edition> = Vec::new();
    for edition in answered {
        if edition.spans_years()
            && let Some(rows) = yearly_rows.next()
        {
            editions.extend(split_by_year(&edition, rows));
        } else {
            editions.push(edition);
        }
    }
    output::emit(report(&search, &editions));
    Ok(())
}

const TOO_MANY_ROWS_STATUS: u16 = 413;

async fn answers_for<T, F, Fut>(meets: &[String], ask: F) -> Result<Vec<T>>
where
    F: Fn(Vec<String>) -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let mut answers = Vec::new();
    let mut batches: Vec<&[String]> = meets.chunks(ATTENDANCE_BATCH).rev().collect();
    while let Some(batch) = batches.pop() {
        match ask(batch.to_vec()).await {
            Ok(answer) => answers.push(answer),
            Err(error) if too_many_rows(&error) => match batch {
                [meet] => bail!(too_large_to_read(meet)),
                _ => {
                    let (first, second) = halves(batch);
                    batches.push(second);
                    batches.push(first);
                }
            },
            Err(error) => return Err(error),
        }
    }
    Ok(answers)
}

fn too_large_to_read(meet: &str) -> String {
    format!("\"{meet}\" is too large to read in one request; try again later or report it.")
}

fn too_many_rows(error: &anyhow::Error) -> bool {
    FunctionError::status_of(error) == Some(TOO_MANY_ROWS_STATUS)
}

fn halves(batch: &[String]) -> (&[String], &[String]) {
    batch.split_at(batch.len().div_ceil(2))
}

impl Edition {
    fn spans_years(&self) -> bool {
        match (&self.first_date, &self.last_date) {
            (Some(first), Some(last)) => first.get(..4) != last.get(..4),
            _ => false,
        }
    }
}

pub(crate) fn split_by_year(edition: &Edition, rows: Vec<LiftingResults>) -> Vec<Edition> {
    let years = editions_by_year(rows);
    let registered_year = edition
        .start_date
        .as_deref()
        .and_then(|date| date.get(..4))
        .filter(|year| year.bytes().all(|byte| byte.is_ascii_digit()))
        .or_else(|| years.keys().last().map(String::as_str))
        .map(str::to_string);
    let upcoming = registered_year
        .as_ref()
        .filter(|year| !years.contains_key(*year) && edition.registrations > 0)
        .map(|_| Edition {
            meet: edition.meet.clone(),
            lifters: 0,
            registrations: edition.registrations,
            first_date: None,
            last_date: None,
            start_date: edition.start_date.clone(),
            end_date: edition.end_date.clone(),
            status: edition.status.clone(),
            results_titles: Vec::new(),
        });
    years
        .iter()
        .map(|(year, rows)| {
            let lifters: std::collections::HashSet<String> = rows.iter().map(counted_key).collect();
            let first_date = rows.iter().map(|row| row.date.clone()).min();
            let last_date = rows.iter().map(|row| row.date.clone()).max();
            let registered = registered_year.as_deref() == Some(year.as_str());
            Edition {
                meet: edition.meet.clone(),
                lifters: lifters.len(),
                registrations: if registered { edition.registrations } else { 0 },
                first_date,
                last_date,
                start_date: edition.start_date.clone().filter(|_| registered),
                end_date: edition.end_date.clone().filter(|_| registered),
                status: edition.status.clone().filter(|_| registered),
                results_titles: edition.results_titles.clone(),
            }
        })
        .chain(upcoming)
        .collect()
}

pub(crate) fn merge_registrations(editions: &[Edition]) -> Vec<Edition> {
    let mut merged: Vec<Edition> = editions
        .iter()
        .filter(|edition| edition.lifters > 0 || edition.registrations == 0)
        .cloned()
        .collect();
    for registration in editions
        .iter()
        .filter(|edition| edition.lifters == 0 && edition.registrations > 0)
    {
        let twin = merged.iter_mut().find(|results| {
            results.lifters > 0
                && results.year() == registration.year()
                && equivalent_meets(&registration.meet, &results.meet)
        });
        match twin {
            Some(results) => {
                results.registrations = results.registrations.max(registration.registrations);
                if results.start_date.is_none() {
                    results.start_date = registration.start_date.clone();
                    results.end_date = registration.end_date.clone();
                    results.status = registration.status.clone();
                }
            }
            None => merged.push(registration.clone()),
        }
    }
    merged
}

fn dates(edition: &Edition) -> (&str, &str) {
    let year = edition.year();
    let falls_in_its_year = |date: &str| date.get(..4) == year.as_deref();
    let meet = edition
        .start_date
        .as_deref()
        .zip(edition.end_date.as_deref())
        .filter(|(start, end)| falls_in_its_year(start) || falls_in_its_year(end));
    let results = edition
        .first_date
        .as_deref()
        .zip(edition.last_date.as_deref());
    meet.or(results).unwrap_or_default()
}

pub(crate) fn report(search: &str, editions: &[Edition]) -> Report {
    let editions = merge_registrations(editions);
    let mut sorted: Vec<&Edition> = editions.iter().collect();
    sorted.sort_by(|a, b| {
        a.year()
            .cmp(&b.year())
            .then_with(|| dates(a).0.cmp(dates(b).0))
            .then_with(|| a.meet.cmp(&b.meet))
    });

    let mut meets = Table::new();
    meets.set_header(vec![
        "Year",
        "Meet",
        "Dates",
        "Registered",
        "Lifters With Results",
        "Status",
    ]);
    let mut meets_data = Table::new();
    meets_data.set_header(vec![
        "Year",
        "Meet",
        "Start Date",
        "End Date",
        "Registered",
        "Lifters With Results",
        "Status",
    ]);
    for edition in &sorted {
        let (start, end) = dates(edition);
        let status = match (edition.lifters > 0, edition.registrations > 0) {
            (true, _) => "Results in".to_string(),
            (false, true) => format!(
                "Registrations only{}",
                edition
                    .status
                    .as_deref()
                    .map(|status| format!(" ({status})"))
                    .unwrap_or_default()
            ),
            (false, false) => "No entries".to_string(),
        };
        meets.add_row(vec![
            edition.year().unwrap_or_default(),
            edition.meet.clone(),
            date_range(start, end),
            count(edition.registrations),
            count(edition.lifters),
            status.clone(),
        ]);
        meets_data.add_row(vec![
            edition.year().unwrap_or_default(),
            edition.meet.clone(),
            start.to_string(),
            end.to_string(),
            count(edition.registrations),
            count(edition.lifters),
            status,
        ]);
    }

    let mut years: BTreeMap<String, (usize, usize, usize, bool)> = BTreeMap::new();
    let counted_with_meet: HashSet<&str> = sorted
        .iter()
        .flat_map(|edition| edition.results_titles.iter().map(String::as_str))
        .collect();
    for edition in sorted
        .iter()
        .filter(|edition| !counted_with_meet.contains(edition.meet.as_str()))
    {
        let entry = years
            .entry(edition.year().unwrap_or_else(|| "?".into()))
            .or_default();
        entry.0 += 1;
        entry.1 += edition.registrations;
        if edition.lifters > 0 {
            entry.2 += edition.lifters;
        } else {
            entry.2 += edition.registrations;
            entry.3 |= edition.registrations > 0;
        }
    }
    let mut by_year = Table::new();
    by_year.set_header(vec![
        "Year",
        "Meets",
        "Registered",
        "Athletes",
        "Change",
        "Counted From",
    ]);
    let mut previous: Option<usize> = None;
    for (year, (meets_count, registered, athletes, from_registrations)) in &years {
        let change = previous
            .filter(|previous| *previous > 0)
            .map(|previous| {
                let delta = *athletes as f64 - previous as f64;
                format!("{:+} ({:+.1}%)", delta, delta * 100.0 / previous as f64)
            })
            .unwrap_or_else(|| "N/A".into());
        by_year.add_row(vec![
            year.clone(),
            meets_count.to_string(),
            count(*registered),
            athletes.to_string(),
            change,
            if *from_registrations {
                "Registrations (results not in yet)".to_string()
            } else {
                "Results".to_string()
            },
        ]);
        previous = Some(*athletes);
    }

    let latest = sorted
        .last()
        .map(|edition| dates(edition).0)
        .filter(|start| !start.is_empty());
    Report::new()
        .titled(format!(
            "ATTENDANCE — meets named like \"{search}\"{}",
            latest
                .map(|date| format!(" (latest {})", us_date(date)))
                .unwrap_or_default()
        ))
        .headed("by_year", "BY YEAR", by_year)
        .headed_with_data("editions", "EDITIONS", meets, meets_data)
}

fn count(value: usize) -> String {
    if value == 0 {
        NO_VALUE.into()
    } else {
        value.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_registrations_show_the_no_value_dash_and_export_as_null() {
        assert_eq!(count(0), NO_VALUE);
        assert_eq!(count(12), "12");
        assert_eq!(output::value(&count(0)), serde_json::Value::Null);
        assert_eq!(output::value(&count(12)), serde_json::json!(12));
    }

    fn refused(status: u16) -> anyhow::Error {
        anyhow::Error::new(FunctionError {
            function: "meets:attendance".to_owned(),
            status: Some(status),
            reason: "refused".to_owned(),
        })
    }

    fn meets(count: usize) -> Vec<String> {
        (1..=count).map(|n| format!("meet {n}")).collect()
    }

    #[tokio::test]
    async fn a_batch_refused_as_too_many_rows_is_asked_for_in_halves_keeping_the_meets_in_order() {
        let asked = std::cell::RefCell::new(Vec::new());
        let answers = answers_for(&meets(10), |batch| {
            asked.borrow_mut().push(batch.len());
            async move {
                if batch.len() > 2 {
                    Err(refused(413))
                } else {
                    Ok(batch)
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(*asked.borrow(), [8, 4, 2, 2, 4, 2, 2, 2]);
        assert_eq!(answers.concat(), meets(10));
    }

    #[tokio::test]
    async fn one_meet_too_large_to_count_is_an_error_not_an_endless_retry() {
        let asked = std::cell::Cell::new(0);
        let failure = answers_for(&meets(1), |_batch| {
            asked.set(asked.get() + 1);
            async { Err::<Vec<String>, _>(refused(413)) }
        })
        .await
        .unwrap_err();
        assert_eq!(asked.get(), 1);
        assert_eq!(
            failure.to_string(),
            "\"meet 1\" is too large to read in one request; try again later or report it."
        );
    }

    #[tokio::test]
    async fn any_other_refusal_ends_the_run_without_a_retry() {
        let asked = std::cell::Cell::new(0);
        let failure = answers_for(&meets(8), |_batch| {
            asked.set(asked.get() + 1);
            async { Err::<Vec<String>, _>(refused(400)) }
        })
        .await
        .unwrap_err();
        assert_eq!(asked.get(), 1);
        assert!(!too_many_rows(&failure));
    }

    #[test]
    fn halves_put_the_odd_meet_in_the_first_half() {
        let names: Vec<String> = (1..=5).map(|n| format!("meet {n}")).collect();
        let (first, second) = halves(&names);
        assert_eq!(first, &names[..3]);
        assert_eq!(second, &names[3..]);
        let (first, second) = halves(&names[..2]);
        assert_eq!((first.len(), second.len()), (1, 1));
    }

    fn edition(
        meet: &str,
        lifters: usize,
        registrations: usize,
        first: Option<&str>,
        start: Option<&str>,
    ) -> Edition {
        Edition {
            meet: meet.into(),
            lifters,
            registrations,
            first_date: first.map(str::to_string),
            last_date: first.map(str::to_string),
            start_date: start.map(str::to_string),
            end_date: start.map(str::to_string),
            status: Some("upcoming".into()),
            results_titles: Vec::new(),
        }
    }

    #[test]
    fn a_linked_results_title_is_counted_once_in_the_years() {
        let mut nationals = edition("2026 Nationals", 300, 320, Some("2026-06-20"), None);
        nationals.results_titles = vec!["The 2026 National Junior Championships".into()];
        let junior = edition(
            "The 2026 National Junior Championships",
            100,
            0,
            Some("2026-06-21"),
            None,
        );
        let json = report("2026 national", &[nationals, junior]).to_json();
        let by_year = json["by_year"].as_array().unwrap();
        assert_eq!(by_year[0]["athletes"], 300);
        assert_eq!(by_year[0]["meets"], 1);
        assert_eq!(json["editions"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn years_count_results_or_registrations_before_results() {
        let editions = vec![
            edition(
                "2024 Ohio WSO Championships",
                174,
                0,
                Some("2024-08-31"),
                None,
            ),
            edition(
                "2025 Ohio WSO Championships",
                144,
                150,
                Some("2025-08-17"),
                Some("2025-08-16"),
            ),
            edition(
                "2026 Ohio WSO Championships",
                0,
                160,
                None,
                Some("2026-10-10"),
            ),
        ];
        let json = report("ohio wso", &editions).to_json();
        let by_year = json["by_year"].as_array().unwrap();
        assert_eq!(by_year[0]["athletes"], 174);
        assert_eq!(by_year[1]["athletes"], 144);
        assert_eq!(by_year[2]["athletes"], 160);
        assert_eq!(by_year[1]["change"], "-30 (-17.2%)");
        assert_eq!(by_year[1]["counted_from"], "Results");
        assert_eq!(
            by_year[2]["counted_from"],
            "Registrations (results not in yet)"
        );
        let editions = json["editions"].as_array().unwrap();
        assert_eq!(editions[2]["status"], "Registrations only (upcoming)");
        assert_eq!(editions[0]["registered"], serde_json::Value::Null);
        assert_eq!(editions[0]["lifters_with_results"], 174);
        assert_eq!(editions[1]["start_date"], "2025-08-16");
        assert_eq!(editions[2]["start_date"], "2026-10-10");
        assert_eq!(editions[2]["end_date"], "2026-10-10");
    }

    fn dated(meet: &str, results: (&str, &str), meet_dates: Option<(&str, &str)>) -> Edition {
        Edition {
            last_date: Some(results.1.into()),
            start_date: meet_dates.map(|(start, _)| start.into()),
            end_date: meet_dates.map(|(_, end)| end.into()),
            ..edition(meet, 300, 0, Some(results.0), None)
        }
    }

    fn exported_dates(editions: &[Edition]) -> Vec<(String, String, String)> {
        let json = report("nationals", editions).to_json();
        let text = |value: &serde_json::Value| value.as_str().unwrap_or_default().to_string();
        json["editions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                (
                    text(&row["meet"]),
                    text(&row["start_date"]),
                    text(&row["end_date"]),
                )
            })
            .collect()
    }

    fn listed_meets(editions: &[Edition]) -> Vec<String> {
        exported_dates(editions)
            .into_iter()
            .map(|(meet, _, _)| meet)
            .collect()
    }

    #[test]
    fn an_edition_shows_its_meets_dates_and_without_them_its_results_dates() {
        let editions = [
            dated(
                "2026 Nationals",
                ("2026-06-28", "2026-06-28"),
                Some(("2026-06-20", "2026-06-28")),
            ),
            dated("2025 Nationals", ("2025-06-21", "2025-06-22"), None),
        ];
        assert_eq!(
            exported_dates(&editions),
            [
                (
                    "2025 Nationals".into(),
                    "2025-06-21".into(),
                    "2025-06-22".into()
                ),
                (
                    "2026 Nationals".into(),
                    "2026-06-20".into(),
                    "2026-06-28".into()
                ),
            ]
        );
        let text = report("nationals", &editions).to_text();
        assert!(text.contains("Jun 20 – 28, 2026"), "{text}");
        assert!(text.contains("(latest Jun 20, 2026)"), "{text}");
    }

    #[test]
    fn a_meets_dates_in_another_year_never_date_older_results() {
        let editions = [dated(
            "Spring Nationals",
            ("2024-03-16", "2024-03-17"),
            Some(("2026-03-10", "2026-03-11")),
        )];
        assert_eq!(
            exported_dates(&editions),
            [(
                "Spring Nationals".into(),
                "2024-03-16".into(),
                "2024-03-17".into()
            )]
        );
    }

    #[test]
    fn a_meet_over_new_year_keeps_its_own_dates() {
        let editions = [dated(
            "New Year Nationals",
            ("2026-01-01", "2026-01-01"),
            Some(("2025-12-30", "2026-01-01")),
        )];
        assert_eq!(
            exported_dates(&editions),
            [(
                "New Year Nationals".into(),
                "2025-12-30".into(),
                "2026-01-01".into()
            )]
        );
    }

    #[test]
    fn a_years_editions_are_listed_by_the_dates_they_show() {
        let editions = [
            dated("Spring Nationals", ("2026-03-27", "2026-03-27"), None),
            dated(
                "Masters Nationals",
                ("2026-03-29", "2026-03-29"),
                Some(("2026-03-25", "2026-03-29")),
            ),
        ];
        assert_eq!(
            listed_meets(&editions),
            ["Masters Nationals", "Spring Nationals"]
        );
    }

    #[test]
    fn editions_that_start_together_are_listed_by_name() {
        let editions = [
            dated("Youth Nationals", ("2026-06-26", "2026-06-26"), None),
            dated("Junior Nationals", ("2026-06-26", "2026-06-28"), None),
        ];
        assert_eq!(
            listed_meets(&editions),
            ["Junior Nationals", "Youth Nationals"]
        );
    }

    #[test]
    fn a_name_held_every_year_counts_each_year() {
        use crate::utils::stats::tests::row;
        let lift = |name: &str, date: &str| {
            row(
                name,
                date,
                "Testify Leprechaun Lift-off",
                "Open Men's 89kg",
                88.0,
                [100.0, 0.0, 0.0],
                [120.0, 0.0, 0.0],
            )
        };
        let merged = Edition {
            meet: "Testify Leprechaun Lift-off".into(),
            lifters: 3,
            registrations: 0,
            first_date: Some("2018-03-10".into()),
            last_date: Some("2024-03-16".into()),
            start_date: None,
            end_date: None,
            status: None,
            results_titles: Vec::new(),
        };
        assert!(merged.spans_years());
        let editions = split_by_year(
            &merged,
            vec![
                lift("Ada", "2018-03-10"),
                lift("Bo", "2018-03-10"),
                lift("Ada", "2024-03-16"),
                lift("ADA", "2024-03-17"),
            ],
        );
        assert_eq!(editions.len(), 2);
        assert_eq!(editions[0].year().as_deref(), Some("2018"));
        assert_eq!(editions[0].lifters, 2);
        assert_eq!(editions[1].lifters, 1);
        assert_eq!(editions[1].last_date.as_deref(), Some("2024-03-17"));
        let json = report("testify", &editions).to_json();
        assert_eq!(json["by_year"][1]["change"], "-1 (-50.0%)");
    }

    #[test]
    fn registrations_for_a_year_without_results_are_that_years_edition() {
        use crate::utils::stats::tests::row;
        let lift = |name: &str, date: &str| {
            row(
                name,
                date,
                "Spring Open",
                "Open Men's 89kg",
                88.0,
                [100.0, 0.0, 0.0],
                [120.0, 0.0, 0.0],
            )
        };
        let tracked = Edition {
            meet: "Spring Open".into(),
            lifters: 2,
            registrations: 100,
            first_date: Some("2023-03-11".into()),
            last_date: Some("2024-03-16".into()),
            start_date: Some("2026-03-10".into()),
            end_date: Some("2026-03-11".into()),
            status: Some("upcoming".into()),
            results_titles: Vec::new(),
        };
        let editions = split_by_year(
            &tracked,
            vec![lift("Ada", "2023-03-11"), lift("Bo", "2024-03-16")],
        );
        let years: Vec<Option<String>> = editions.iter().map(Edition::year).collect();
        assert_eq!(
            years,
            [
                Some("2023".into()),
                Some("2024".into()),
                Some("2026".into())
            ]
        );
        assert_eq!(editions[1].registrations, 0);
        assert_eq!(editions[1].lifters, 1);
        assert_eq!(editions[2].lifters, 0);
        assert_eq!(editions[2].registrations, 100);
        assert_eq!(editions[2].status.as_deref(), Some("upcoming"));
        let starts: Vec<String> = exported_dates(&editions)
            .into_iter()
            .map(|(_, start, _)| start)
            .collect();
        assert_eq!(starts, ["2023-03-11", "2024-03-16", "2026-03-10"]);

        let undated = Edition {
            start_date: None,
            end_date: None,
            ..tracked
        };
        let editions = split_by_year(
            &undated,
            vec![lift("Ada", "2023-03-11"), lift("Bo", "2024-03-16")],
        );
        assert_eq!(editions.len(), 2);
        assert_eq!(editions[1].registrations, 100);
    }

    #[test]
    fn registrations_under_another_spelling_join_their_results() {
        let editions = vec![
            edition(
                "2026 VIRUS Weightlifting Series 1",
                0,
                1382,
                None,
                Some("2026-03-05"),
            ),
            edition(
                "2026 Virus Weightlifting Series 1",
                1291,
                0,
                Some("2026-03-05"),
                None,
            ),
            edition(
                "2026 Virus Weightlifting Series 2, Powered by Rogue Fitness",
                573,
                677,
                Some("2026-09-13"),
                Some("2026-09-13"),
            ),
            edition(
                "2026 Masters National Championships & National University Championships",
                0,
                1071,
                None,
                Some("2026-04-09"),
            ),
            edition(
                "The 2026 USA Weightlifting Masters National Championships Powered by Rogue Fitness",
                504,
                0,
                Some("2026-04-09"),
                None,
            ),
            edition(
                "2026 Ohio WSO Championships",
                0,
                160,
                None,
                Some("2026-10-10"),
            ),
        ];
        let json = report("virus", &editions).to_json();
        let by_year = json["by_year"].as_array().unwrap();
        assert_eq!(by_year[0]["meets"], 4);
        assert_eq!(by_year[0]["athletes"], 2528);
        let rows = json["editions"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        let series_1 = rows
            .iter()
            .find(|row| row["meet"] == "2026 Virus Weightlifting Series 1")
            .unwrap();
        assert_eq!(series_1["registered"], 1382);
        assert_eq!(series_1["status"], "Results in");
    }
}
