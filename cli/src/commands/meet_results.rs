use std::collections::HashMap;

use anyhow::{Result, anyhow, bail};
use clap::Parser;
use meetcal_wire::answers::LiftingResult;
use meetcal_wire::names::fold;
use tokio::task::JoinSet;

use crate::types::editions::{EditionSummary, MeetSummary};
use crate::utils::{
    backend::{queries, query, query_each},
    cell::Cell,
    format::capitalized,
    make_rate::make_rate_tables,
    meet_names::{SPONSOR_WORDS, editions_by_year, series_name},
    names::{MAX_NAME_PAGES, NameKind, just_before, meet_names_between, not_found},
    output::{self, Column, Report, Rows, column},
    stats::{
        Division, Gender, Lift, QPOINTS_LABEL, SINCLAIR_LABEL, row_qpoints, row_sinclair,
        valid_lift, valid_total,
    },
};

pub(crate) const EDITIONS: i32 = 3;
pub(crate) const TOP_SINCLAIR: usize = 10;

#[derive(Parser)]
#[command(
    name = "meet-results",
    after_help = r#"Examples:
  meetcal meet-results "2026 AZ Summer Slam Nationals Qualifier"
  meetcal meet-results "2026 Ohio WSO Championships" --no-history
  meetcal meet-results "Testify Leprechaun Lift-off" --year 2022"#
)]
#[command(
    about = "Show a meet's results and statistics: every result with its Sinclair, the heaviest lifts, the top Q-points and Sinclair lifters (men and women apart), bomb-outs, make rates by attempt, and how the meet compares with its previous editions",
    long_about = "Show a meet's results and statistics: every result with its Sinclair, the heaviest lifts, the top Q-points and Sinclair lifters (men and women apart), bomb-outs, make rates by attempt, and how the meet compares with its previous editions.\n\nA meet held every year under one name (no year in it) has a results edition per year: the latest is shown, and `--year` picks another."
)]
pub struct MeetResultsArgs {
    #[arg(help = "Meet to search for")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(
        help = "The edition to show, by year, for a meet held under one name every year (default: the latest)"
    )]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: Option<i32>,

    #[arg(help = "Skip the comparison with the meet's previous editions (a few lookups)")]
    #[arg(long)]
    pub no_history: bool,
}

pub(crate) const SUMMARY_MEETS_PER_READ: usize = 4;

async fn edition_summaries(meets: &[String]) -> Result<Vec<EditionSummary>> {
    let reads = meets
        .chunks(SUMMARY_MEETS_PER_READ)
        .map(|batch| serde_json::json!({ "meets": batch }))
        .collect();
    Ok(query_each(queries::MEET_SUMMARIES, reads)
        .await?
        .into_iter()
        .flatten()
        .map(EditionSummary::from)
        .collect())
}

pub async fn run(args: MeetResultsArgs) -> Result<()> {
    let name = args.name;
    let asked = [name.clone()];
    let (rows, own_editions) = tokio::try_join!(meet_rows(&name), edition_summaries(&asked))?;
    if rows.is_empty() {
        let message = format!("No results found for meet \"{name}\"");
        return Err(not_found(NameKind::ResultsMeet, &name, message).await);
    }

    let mut years = editions_by_year(rows);
    let year = match args.year {
        Some(year) => year.to_string(),
        None => years.keys().last().cloned().unwrap_or_default(),
    };
    let Some(results) = years.remove(&year) else {
        let held: Vec<&str> = years.keys().map(String::as_str).collect();
        bail!(
            "\"{name}\" has no results in {year}. It has results in {}.",
            held.join(", ")
        );
    };
    let other_years: Vec<String> = years.keys().cloned().collect();

    let own_editions: Vec<EditionSummary> = own_editions
        .into_iter()
        .map(|edition| EditionSummary {
            meet: name.clone(),
            ..edition
        })
        .collect();
    let this_edition = own_editions
        .iter()
        .find(|edition| edition.year == year)
        .cloned()
        .ok_or_else(|| {
            anyhow!(
                "MeetCal has no summary of the {year} edition of \"{name}\" yet; try again in a \
                 minute"
            )
        })?;
    let earlier = if args.no_history {
        Vec::new()
    } else {
        earlier_editions(&name, &year, own_editions).await?
    };

    output::emit(report(
        &results,
        &this_edition,
        &earlier,
        &other_years,
        !args.no_history,
    ));
    Ok(())
}

async fn meet_rows(meet: &str) -> Result<Vec<LiftingResult>> {
    query(queries::MEET_RESULTS, &serde_json::json!({ "meet": meet })).await
}

async fn earlier_editions(
    meet: &str,
    year: &str,
    own_editions: Vec<EditionSummary>,
) -> Result<Vec<EditionSummary>> {
    let Ok(current) = year.parse::<i32>() else {
        return Ok(Vec::new());
    };
    let wanted = |edition_year: &str| {
        edition_year
            .parse::<i32>()
            .is_ok_and(|y| (current - EDITIONS..current).contains(&y))
    };
    let candidates: Vec<String> = edition_names(meet, current)
        .await?
        .into_iter()
        .filter(|candidate| {
            year_in(candidate).is_none_or(|(_, y)| (current - EDITIONS..current).contains(&y))
        })
        .collect();
    let mut editions: Vec<EditionSummary> = own_editions
        .into_iter()
        .chain(edition_summaries(&candidates).await?)
        .filter(|edition| wanted(&edition.year))
        .collect();
    editions.sort_by(|a, b| b.year.cmp(&a.year).then_with(|| a.meet.cmp(&b.meet)));
    Ok(editions)
}

async fn edition_names(meet: &str, year: i32) -> Result<Vec<String>> {
    let series = series_name(meet);
    if series.is_empty() {
        return Ok(Vec::new());
    }
    let mut tasks = JoinSet::new();
    for prefix in name_prefixes(&series, year) {
        let after = Some(just_before(&prefix));
        let before = Some(format!("{prefix}\u{10FFFF}"));
        tasks.spawn(meet_names_between(
            "results",
            after,
            before,
            MAX_NAME_PAGES,
            false,
        ));
    }
    let mut names = Vec::new();
    while let Some(listed) = tasks.join_next().await {
        for name in listed?? {
            if name != meet && series_name(&name) == series && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names.sort();
    Ok(names)
}

fn name_prefixes(series: &str, year: i32) -> Vec<String> {
    let mut prefixes = Vec::new();
    for earlier in year - EDITIONS..year {
        prefixes.push(earlier.to_string());
        prefixes.push(format!("The {earlier}"));
    }
    if let Some(first) = series.chars().next() {
        let upper: String = first.to_uppercase().collect();
        prefixes.push(format!("The {upper}"));
        prefixes.push(upper);
        prefixes.push(first.to_string());
    }
    for sponsor in SPONSOR_WORDS {
        let capitalized = capitalized(sponsor);
        prefixes.push(format!("The {capitalized}"));
        prefixes.push(capitalized);
        prefixes.push(sponsor.to_uppercase());
        prefixes.push((*sponsor).to_string());
    }
    prefixes.dedup();
    prefixes
}

pub(crate) fn year_in(meet: &str) -> Option<(usize, i32)> {
    let bytes = meet.as_bytes();
    let is_digit_at = |at: Option<usize>| {
        at.and_then(|at| bytes.get(at))
            .is_some_and(u8::is_ascii_digit)
    };
    bytes.windows(4).enumerate().find_map(|(i, candidate)| {
        let bounded = !is_digit_at(i.checked_sub(1)) && !is_digit_at(i.checked_add(4));
        if !bounded || !candidate.iter().all(u8::is_ascii_digit) {
            return None;
        }
        let year = candidate
            .iter()
            .fold(0, |year, digit| year * 10 + i32::from(digit - b'0'));
        (1950..=2100).contains(&year).then_some((i, year))
    })
}

const GENDERS: [Gender; 2] = [Gender::Men, Gender::Women];

pub(crate) fn performances(rows: &[LiftingResult]) -> Vec<Vec<&LiftingResult>> {
    type Performance = (String, String, [u64; 7]);
    let mut in_first_seen_order: Vec<Performance> = Vec::new();
    let mut rows_of: HashMap<Performance, Vec<&LiftingResult>> = HashMap::new();
    for row in rows {
        let lifts = [
            row.body_weight,
            row.snatch1,
            row.snatch2,
            row.snatch3,
            row.cj1,
            row.cj2,
            row.cj3,
        ]
        .map(f64::to_bits);
        let key = (fold(&row.name), row.date.clone(), lifts);
        if !rows_of.contains_key(&key) {
            in_first_seen_order.push(key.clone());
        }
        rows_of.entry(key).or_default().push(row);
    }
    in_first_seen_order
        .iter()
        .filter_map(|performance| rows_of.remove(performance))
        .collect()
}

fn one_row_per_performance(rows: &[LiftingResult]) -> Vec<&LiftingResult> {
    performances(rows)
        .into_iter()
        .filter_map(|group| group.first().copied())
        .collect()
}

type Score = fn(&LiftingResult) -> Option<f64>;

fn top_table(results: &[LiftingResult], score: Score, label: Column, gender: Gender) -> Rows {
    let mut ranked: Vec<(&LiftingResult, f64)> = performances(results)
        .into_iter()
        .filter_map(|group| {
            group
                .into_iter()
                .filter(|row| Division::parse(&row.age).gender == Some(gender))
                .filter_map(|row| score(row).map(|value| (row, value)))
                .reduce(|best, next| if next.1 > best.1 { next } else { best })
        })
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    let columns = [
        column("rank", "Rank"),
        column("athlete", "Athlete"),
        column("division", "Division"),
        column("bw", "BW"),
        column("total", "Total"),
        label,
    ];
    let top = (1..).zip(ranked.into_iter().take(TOP_SINCLAIR));
    let rows = top.map(|(rank, (row, value))| {
        [
            Cell::count(rank),
            Cell::text(&row.name),
            Cell::text(&row.age),
            Cell::body_weight(row.body_weight),
            Cell::number(row.total),
            Cell::points(Some(value)),
        ]
    });
    Rows::new(columns, rows)
}

fn result_rows(results: &[LiftingResult]) -> Rows {
    let columns = [
        column("name", "Name"),
        column("class", "Class"),
        column("bw", "BW"),
        column("adaptive", "Adaptive"),
        column("sn1", "Sn1"),
        column("sn2", "Sn2"),
        column("sn3", "Sn3"),
        column("cj1", "CJ1"),
        column("cj2", "CJ2"),
        column("cj3", "CJ3"),
        column("total", "Total"),
        column("sinclair", SINCLAIR_LABEL),
        column("q_points", QPOINTS_LABEL),
    ];
    let mut sorted: Vec<&LiftingResult> = results.iter().collect();
    sorted.sort_by(|a, b| b.total.total_cmp(&a.total));
    let rows = sorted.into_iter().map(|result| {
        let [sn1, sn2, sn3, cj1, cj2, cj3] = result.attempts().map(Cell::number);
        [
            Cell::text(&result.name),
            Cell::text(&result.age),
            Cell::body_weight(result.body_weight),
            Cell::flag(result.adaptive),
            sn1,
            sn2,
            sn3,
            cj1,
            cj2,
            cj3,
            Cell::number(result.total),
            Cell::points(row_sinclair(result)),
            Cell::points(row_qpoints(result)),
        ]
    });
    Rows::new(columns, rows)
}

fn average_total(summary: &MeetSummary) -> Cell {
    let average = summary.average_total;
    let shown = average.map(|average| format!("{average:.1}"));
    Cell::optional(average).shown_as(shown.unwrap_or_default())
}

fn summary_rows(summary: &MeetSummary) -> Rows {
    let bomb_out_rate =
        (summary.athletes > 0).then(|| summary.bomb_outs as f64 * 100.0 / summary.athletes as f64);
    Rows::one(
        [
            column("athletes", "Athletes"),
            column("bomb_outs", "Bomb-Outs"),
            column("bomb_out_rate", "Bomb-Out Rate"),
            column("average_total", "Average Total"),
            column("make_rate", "Make Rate"),
        ],
        [
            Cell::count(summary.athletes),
            Cell::count(summary.bomb_outs),
            Cell::percent(bomb_out_rate),
            average_total(summary),
            Cell::percent(summary.make_rate),
        ],
    )
}

fn heaviest_lifts(results: &[LiftingResult]) -> Rows {
    let columns = [
        column("lift", "Lift"),
        column("weight", "Weight"),
        column("athlete", "Athlete"),
        column("division", "Division"),
    ];
    let lifts: [(&str, Score); 3] = [
        ("Snatch", |row| valid_lift(row, Lift::Snatch)),
        ("C&J", |row| valid_lift(row, Lift::CleanAndJerk)),
        ("Total", valid_total),
    ];
    let rows = lifts.into_iter().filter_map(|(label, value)| {
        let (row, weight) = results
            .iter()
            .filter_map(|row| value(row).map(|weight| (row, weight)))
            .max_by(|a, b| a.1.total_cmp(&b.1))?;
        Some([
            Cell::text(label),
            Cell::number(weight),
            Cell::text(&row.name),
            Cell::text(&row.age),
        ])
    });
    Rows::new(columns, rows)
}

fn edition_rows<'a>(editions: impl Iterator<Item = &'a EditionSummary>) -> Rows {
    let columns = [
        column("year", "Year"),
        column("meet", "Meet"),
        column("athletes", "Athletes"),
        column("average_total", "Average Total"),
        column("make_rate", "Make Rate"),
        column("bomb_outs", "Bomb-Outs"),
        column("best_sinclair_men", "Best Sinclair Men"),
        column("best_sinclair_men_athlete", "Best Sinclair Men Athlete"),
        column("best_sinclair_women", "Best Sinclair Women"),
        column("best_sinclair_women_athlete", "Best Sinclair Women Athlete"),
        column("best_q_points_men", "Best Q-points Men"),
        column("best_q_points_men_athlete", "Best Q-points Men Athlete"),
        column("best_q_points_women", "Best Q-points Women"),
        column("best_q_points_women_athlete", "Best Q-points Women Athlete"),
    ];
    let best = |best: &Option<(f64, String)>| {
        let (score, name) = best.as_ref().map(|(score, name)| (*score, name)).unzip();
        [
            Cell::points(score),
            Cell::text(name.map_or("", String::as_str)),
        ]
    };
    let rows = editions.map(|edition| {
        let summary = &edition.summary;
        let [sinclair_men, sinclair_women] = summary.best_sinclair.each_ref().map(best);
        let [qpoints_men, qpoints_women] = summary.best_qpoints.each_ref().map(best);
        let [sinclair_man_score, sinclair_man] = sinclair_men;
        let [sinclair_woman_score, sinclair_woman] = sinclair_women;
        let [qpoints_man_score, qpoints_man] = qpoints_men;
        let [qpoints_woman_score, qpoints_woman] = qpoints_women;
        [
            Cell::year(&edition.year),
            Cell::text(&edition.meet),
            Cell::count(summary.athletes),
            average_total(summary),
            Cell::percent(summary.make_rate),
            Cell::count(summary.bomb_outs),
            sinclair_man_score,
            sinclair_man,
            sinclair_woman_score,
            sinclair_woman,
            qpoints_man_score,
            qpoints_man,
            qpoints_woman_score,
            qpoints_woman,
        ]
    });
    Rows::new(columns, rows)
}

pub(crate) fn report(
    results: &[LiftingResult],
    this_edition: &EditionSummary,
    earlier: &[EditionSummary],
    other_years: &[String],
    history: bool,
) -> Report {
    let (by_attempt, by_lift) = make_rate_tables(&one_row_per_performance(results));
    let mut report = Report::new()
        .table("results", result_rows(results))
        .headed("summary", "SUMMARY", summary_rows(&this_edition.summary))
        .headed("heaviest_lifts", "HEAVIEST LIFTS", heaviest_lifts(results));
    for (score, label, key, heading) in [
        (
            row_qpoints as fn(&LiftingResult) -> Option<f64>,
            column("q_points", QPOINTS_LABEL),
            "top_qpoints",
            "TOP Q-POINTS",
        ),
        (
            row_sinclair,
            column("sinclair", SINCLAIR_LABEL),
            "top_sinclair",
            "TOP SINCLAIR",
        ),
    ] {
        for gender in GENDERS {
            let note = if key == "top_qpoints" {
                " (juniors, seniors and Masters without age factors; no youth)"
            } else {
                ""
            };
            report = report.headed(
                &format!("{key}_{}", gender.label().to_lowercase()),
                format!("{heading} — {}{note}", gender.label().to_uppercase()),
                top_table(results, score, label.clone(), gender),
            );
        }
    }
    report = report
        .headed("make_rate_by_attempt", "MAKE RATES", by_attempt)
        .table("make_rate", by_lift);

    let editions = edition_rows(std::iter::once(this_edition).chain(earlier));
    report = if history && !earlier.is_empty() {
        report.headed("editions", "THIS MEET IN EARLIER YEARS", editions)
    } else {
        report.exported("editions", editions)
    };
    let mut notes = Vec::new();
    if !other_years.is_empty() {
        notes.push(format!(
            "Showing the {} edition. This meet name also has results in {}: pass --year to see one.",
            this_edition.year,
            other_years.join(", ")
        ));
    }
    if history && earlier.is_empty() {
        notes.push(format!(
            "No earlier editions of this meet found in the {EDITIONS} years before {}.",
            this_edition.year
        ));
    }
    if notes.is_empty() {
        report
    } else {
        report.titled(notes.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_result_with_an_unresolved_identity_still_counts_in_the_meets_own_tables() {
        let mut row = crate::utils::stats::tests::raw_row([105.0, 111.0, 0.0], [130.0, 140.0, 0.0]);
        row.identity_conflict = true;
        let json = Report::single("lifts", heaviest_lifts(&[row])).to_json();
        assert_eq!(json[2]["weight"], 251);
    }
    use crate::types::editions::MeetSummary;
    use crate::utils::stats::tests::row;

    fn summary_of(athletes: usize) -> MeetSummary {
        MeetSummary {
            athletes,
            bomb_outs: 1,
            average_total: Some(190.0),
            make_rate: Some(50.0),
            best_sinclair: [None, Some((300.5, "Ada".to_string()))],
            best_qpoints: [None, None],
        }
    }

    #[test]
    fn years_in_names_with_curly_quotes_accents_or_emoji_do_not_panic() {
        assert_eq!(year_in("KC Weightlifting’s Fall Open"), None);
        assert_eq!(year_in("Women’s Open"), None);
        assert_eq!(year_in("Motor City Summer Slam ‘25"), None);
        for (meet, year) in [
            ("Copa Atlético 2026", 2026),
            ("Low Key - Texas ⭐ State Qualifier 2025", 2025),
            ("Kākoʻo Weightlifting Invitational 2024", 2024),
        ] {
            let (index, found) = year_in(meet).unwrap();
            assert_eq!(found, year);
            assert_eq!(&meet[index..index + 4], year.to_string());
        }
        assert_eq!(year_in("The 2026 DMV WSO Championships"), Some((4, 2026)));
        assert_eq!(year_in("Summer Open"), None);
        assert_eq!(year_in("Meet 12345"), None);
    }

    #[test]
    fn earlier_editions_start_with_an_earlier_year_or_the_series_letter() {
        let prefixes = name_prefixes(&series_name("The 2026 DMV WSO Championships"), 2026);
        for prefix in ["2025", "The 2025", "2023", "The 2023", "The D", "D", "d"] {
            assert!(prefixes.iter().any(|p| p == prefix), "{prefix}");
        }
        assert!(!prefixes.iter().any(|p| p == "2026"));
        let prefixes = name_prefixes(
            &series_name("2025 USA Weightlifting National Championships"),
            2025,
        );
        for prefix in ["Nike", "The Nike", "U", "2024"] {
            assert!(prefixes.iter().any(|p| p == prefix), "{prefix}");
        }
    }

    #[test]
    fn the_tables_rank_the_rows_and_show_earlier_years_only_when_there_are_some() {
        let rows = vec![
            row(
                "Ada",
                "2026-01-01",
                "M",
                "Open Women's 64kg",
                63.0,
                [80.0, -85.0, 85.0],
                [100.0, 105.0, -110.0],
            ),
            row(
                "Bo",
                "2026-01-01",
                "M",
                "Open Men's 89kg",
                88.0,
                [-120.0, -120.0, -120.0],
                [150.0, 0.0, 0.0],
            ),
        ];
        let summary = summary_of(2);
        let editions = [EditionSummary {
            meet: "M".into(),
            year: "2026".into(),
            summary,
        }];
        let json = report(&rows, &editions[0], &editions[1..], &[], false).to_json();
        assert_eq!(json["heaviest_lifts"][2]["athlete"], "Ada");
        assert_eq!(json["top_sinclair_women"].as_array().unwrap().len(), 1);
        assert_eq!(json["top_sinclair_men"].as_array().unwrap().len(), 0);
        assert_eq!(json["editions"].as_array().unwrap().len(), 1);
        assert_eq!(json["editions"][0]["year"], 2026);
        assert!(
            !report(&rows, &editions[0], &editions[1..], &[], false)
                .to_text()
                .contains("EARLIER YEARS")
        );

        let with_history = report(&rows, &editions[0], &editions[1..], &[], true);
        assert_eq!(with_history.to_json()["editions"][0]["meet"], "M");
        assert!(!with_history.to_text().contains("EARLIER YEARS"));
    }

    #[test]
    fn a_result_without_a_recorded_body_weight_shows_a_dash() {
        let rows = vec![
            row(
                "Ada",
                "2026-01-01",
                "M",
                "Open Women's 64kg",
                0.0,
                [80.0, -85.0, 85.0],
                [100.0, 105.0, -110.0],
            ),
            row(
                "Bea",
                "2026-01-01",
                "M",
                "Open Women's 64kg",
                63.25,
                [70.0, 75.0, -80.0],
                [90.0, 95.0, -100.0],
            ),
        ];
        let edition = EditionSummary {
            meet: "M".into(),
            year: "2026".into(),
            summary: summary_of(2),
        };
        let report = report(&rows, &edition, &[], &[], false);
        let json = report.to_json();
        assert_eq!(json["results"][0]["name"], "Ada");
        assert_eq!(json["results"][0]["bw"], serde_json::Value::Null);
        assert_eq!(json["results"][1]["bw"], 63.25);
        assert!(report.to_text().contains("| —  "));
    }

    #[test]
    fn men_and_women_are_ranked_apart_and_source_errors_lead_nothing() {
        let rows = vec![
            row(
                "Hampton",
                "2026-06-28",
                "M",
                "Open Men's 65kg",
                64.5,
                [140.0, 0.0, 0.0],
                [175.0, 0.0, 0.0],
            ),
            row(
                "Olivia",
                "2026-06-28",
                "M",
                "Open Women's 77kg",
                76.0,
                [115.0, 0.0, 0.0],
                [145.0, 0.0, 0.0],
            ),
            row(
                "Gunner",
                "2026-06-28",
                "M",
                "Men's 14-15 Age Group 79+kg",
                90.8,
                [-63.0, 633.0, 65.0],
                [85.0, 90.0, -95.0],
            ),
        ];
        let summary = summary_of(3);
        let json = report(
            &rows,
            &EditionSummary {
                meet: "M".into(),
                year: "2026".into(),
                summary,
            },
            &[],
            &[],
            false,
        )
        .to_json();
        assert_eq!(json["top_qpoints_men"][0]["athlete"], "Hampton");
        assert_eq!(json["top_qpoints_women"][0]["athlete"], "Olivia");
        assert_eq!(json["top_sinclair_men"].as_array().unwrap().len(), 1);
        assert_eq!(json["heaviest_lifts"][0]["athlete"], "Hampton");
        assert_eq!(json["heaviest_lifts"][2]["weight"], 315);
    }

    #[test]
    fn a_lifter_listed_in_two_divisions_counts_once() {
        let lift = |name: &str, division: &str, snatch: [f64; 3]| {
            row(
                name,
                "2026-03-01",
                "M",
                division,
                70.0,
                snatch,
                [100.0, -105.0, 0.0],
            )
        };
        let rows = vec![
            lift("Ada Lift", "Open Women's 71kg", [80.0, 0.0, 0.0]),
            lift(
                "Ada  Lift",
                "Women's Masters (40-44) 71kg",
                [80.0, 0.0, 0.0],
            ),
            lift("Bea", "Open Women's 71kg", [-70.0, -70.0, -70.0]),
            lift("Bea", "Women's 16-17 Age Group 71kg", [-70.0, -70.0, -70.0]),
            lift("Ada Lift", "Open Women's 71kg", [60.0, 0.0, 0.0]),
        ];
        let mut rows = rows;
        let mut same_lifts_on_another_day = lift("Ada Lift", "Open Women's 71kg", [60.0, 0.0, 0.0]);
        same_lifts_on_another_day.date = "2026-04-05".into();
        rows.push(same_lifts_on_another_day);
        let summary = summary_of(4);

        let editions = [EditionSummary {
            meet: "M".into(),
            year: "2026".into(),
            summary,
        }];
        let json = report(&rows, &editions[0], &editions[1..], &[], false).to_json();
        assert_eq!(json["results"].as_array().unwrap().len(), 6);
        assert_eq!(json["make_rate"][0]["total_make_rate"], 50);
        let top = json["top_sinclair_women"].as_array().unwrap();
        let names: Vec<&str> = top.iter().filter_map(|r| r["athlete"].as_str()).collect();
        assert_eq!(names, ["Ada Lift", "Ada Lift", "Ada Lift"]);
        assert_eq!(top[0]["total"], 180);
        assert_eq!(top[1]["total"], 160);
        assert_eq!(top[2]["total"], 160);
        assert_eq!(json["top_qpoints_women"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn a_lifter_in_a_youth_and_an_open_division_is_ranked_under_the_one_that_scores() {
        let lift = |division: &str| {
            row(
                "Bea",
                "2026-03-01",
                "M",
                division,
                70.0,
                [70.0, 0.0, 0.0],
                [90.0, 0.0, 0.0],
            )
        };
        let rows = vec![
            lift("Women's 16-17 Age Group 71kg"),
            lift("Open Women's 71kg"),
        ];
        let editions = [EditionSummary {
            meet: "M".into(),
            year: "2026".into(),
            summary: summary_of(1),
        }];
        let json = report(&rows, &editions[0], &editions[1..], &[], false).to_json();
        let top = json["top_qpoints_women"].as_array().unwrap();
        assert_eq!(top.len(), 1);
        assert_eq!(top[0]["division"], "Open Women's 71kg");
        assert_eq!(json["top_sinclair_women"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_meet_held_every_year_under_one_name_shows_one_edition() {
        let lift = |name: &str, date: &str, total_snatch: f64| {
            row(
                name,
                date,
                "Testify Leprechaun Lift-off",
                "Open Men's 89kg",
                88.0,
                [total_snatch, 0.0, 0.0],
                [120.0, 0.0, 0.0],
            )
        };
        let mut years = editions_by_year(vec![
            lift("Colin Reis", "2023-03-11", 100.0),
            lift("Colin Reis", "2024-03-16", 105.0),
            lift("Ada", "2024-03-16", 90.0),
        ]);
        let latest = years.remove("2024").unwrap();
        let editions = [
            EditionSummary {
                meet: "Testify Leprechaun Lift-off".into(),
                year: "2024".into(),
                summary: summary_of(2),
            },
            EditionSummary {
                meet: "Testify Leprechaun Lift-off".into(),
                year: "2023".into(),
                summary: summary_of(1),
            },
        ];
        let report = report(
            &latest,
            &editions[0],
            &editions[1..],
            &["2023".into()],
            true,
        );
        let json = report.to_json();
        assert_eq!(json["results"].as_array().unwrap().len(), 2);
        assert_eq!(json["editions"][1]["year"], 2023);
        assert!(report.to_text().contains("also has results in 2023"));
    }
}
