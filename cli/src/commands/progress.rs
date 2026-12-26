use std::collections::HashSet;

use anyhow::Result;
use clap::Parser;

use crate::utils::athletes::{LifterPick, history};
use crate::utils::cell::Cell;
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::performances::one_row_per_performance;
use crate::utils::stats::{
    Lift, QPOINTS_LABEL, SINCLAIR_LABEL, attempt_habits, bombed_out, chronological_indexes,
    pr_flags_at, row_qpoints, row_sinclair, valid_total,
};
use meetcal_wire::answers::LiftingResult;
use meetcal_wire::answers::PrMarks;
use meetcal_wire::names::fold;

#[derive(Parser)]
#[command(
    name = "progress",
    after_help = r#"Examples:
  meetcal progress "Brandon Victorian"
  meetcal progress "Brandon Victorian" --since 2024"#
)]
#[command(
    about = "Show an athlete's progression: every meet with its Sinclair and PRs, their trend, and their attempt habits (make rate by attempt, jumps between attempts, openers, bomb-outs)"
)]
pub struct ProgressArgs {
    #[arg(help = "Exact athlete name")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(help = "Only results from this year on")]
    #[arg(long, short = 's', value_parser = crate::utils::filters::parse_year)]
    pub since: Option<i32>,

    #[command(flatten)]
    pub pick: LifterPick,
}

pub async fn run(args: ProgressArgs) -> Result<()> {
    let history = history(&args.name, &args.pick).await?;
    let name = history
        .lifter
        .as_ref()
        .map(|lifter| lifter.name.clone())
        .or_else(|| history.rows.first().map(|row| row.name.clone()))
        .unwrap_or(args.name.clone());
    output::emit(report(&name, &history.rows, &history.prs, args.since));
    Ok(())
}

pub(crate) fn report(
    name: &str,
    rows: &[LiftingResult],
    prs: &PrMarks,
    since: Option<i32>,
) -> Report {
    let from = since.map(|year| format!("{year:04}-01-01"));
    let shown: Vec<(&LiftingResult, _)> = chronological_indexes(rows)
        .into_iter()
        .map(|(index, row)| (row, pr_flags_at(prs, index)))
        .filter(|(row, _)| from.as_deref().is_none_or(|from| row.date.as_str() >= from))
        .collect();
    let all: Vec<&LiftingResult> = shown.iter().map(|(row, _)| *row).collect();
    let rows = one_row_per_performance(all.iter().copied());

    let columns = [
        column("date", "Date"),
        column("meet", "Meet"),
        column("division", "Division"),
        column("bw", "BW"),
        column("snatch", "Snatch"),
        column("cj", "C&J"),
        column("total", "Total"),
        column("sinclair", SINCLAIR_LABEL),
        column("q_points", QPOINTS_LABEL),
        column("prs", "PRs"),
    ];
    let results = shown.iter().map(|(row, flags)| {
        [
            Cell::date(&row.date),
            Cell::text(&row.meet),
            Cell::text(&row.age),
            Cell::body_weight(row.body_weight),
            Cell::number(row.snatch_best),
            Cell::number(row.cj_best),
            Cell::number(row.total),
            Cell::points(row_sinclair(row)),
            Cell::points(row_qpoints(row)),
            Cell::text(flags.marks()),
        ]
    });

    Report::new()
        .titled(format!("PROGRESSION — {name}"))
        .table("results", Rows::new(columns, results))
        .headed("trend", "TREND", trend(&rows, &all))
        .headed("attempts", "ATTEMPT HABITS", attempts(&rows))
        .when_empty(format!("No results for {name} in that range."))
}

fn trend(rows: &[&LiftingResult], divisions: &[&LiftingResult]) -> Rows {
    let totals: Vec<&&LiftingResult> = rows
        .iter()
        .filter(|row| valid_total(row).is_some())
        .collect();
    let best = totals
        .iter()
        .fold(None::<&&&LiftingResult>, |best, row| match best {
            Some(kept) if row.total <= kept.total => Some(kept),
            _ => Some(row),
        });
    let best_sinclair = divisions
        .iter()
        .filter_map(|row| row_sinclair(row).map(|score| (score, row)))
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let best_qpoints = divisions
        .iter()
        .filter_map(|row| row_qpoints(row))
        .max_by(|a, b| a.total_cmp(b));
    let change = match (totals.first(), totals.last()) {
        (Some(first), Some(last)) if totals.len() > 1 => Some(last.total - first.total),
        _ => None,
    };
    let bombs = rows.iter().filter(|row| bombed_out(row)).count();
    let meets: HashSet<(String, &str)> = rows
        .iter()
        .map(|row| (fold(&row.meet), row.date.as_str()))
        .collect();

    let total = |row: Option<&&LiftingResult>| Cell::optional(row.map(|row| row.total));
    let date = |row: Option<&&LiftingResult>| Cell::date(row.map_or("", |row| &row.date));
    let columns = [
        column("meets", "Meets"),
        column("first_meet", "First Meet"),
        column("latest_total", "Latest Total"),
        column("best_total", "Best Total"),
        column("best_total_date", "Best Total Date"),
        column("best_sinclair", "Best Sinclair"),
        column("best_q_points", "Best Q-points"),
        column("first_to_latest_total", "First-to-Latest Total"),
        column("bomb_outs", "Bomb-Outs"),
    ];
    let row = rows.first().map(|first| {
        [
            Cell::count(meets.len()),
            date(Some(first)),
            total(totals.last().copied()),
            total(best.copied()),
            date(best.copied()),
            Cell::points(best_sinclair.map(|(score, _)| score)),
            Cell::points(best_qpoints),
            Cell::kilograms_changed(change),
            Cell::count(bombs).shown_as(format!("{bombs} of {}", rows.len())),
        ]
    });
    Rows::new(columns, row)
}

pub(crate) fn attempts(rows: &[&LiftingResult]) -> Rows {
    let columns = [
        column("lift", "Lift"),
        column("1st_make_rate", "1st Make Rate"),
        column("2nd_make_rate", "2nd Make Rate"),
        column("3rd_make_rate", "3rd Make Rate"),
        column("avg_jump_1st_2nd", "Avg Jump 1st-2nd"),
        column("avg_jump_2nd_3rd", "Avg Jump 2nd-3rd"),
        column("opener_of_best", "Opener % of Best"),
    ];
    let lifts: &[Lift] = if rows.is_empty() {
        &[]
    } else {
        &[Lift::Snatch, Lift::CleanAndJerk]
    };
    let habits = lifts.iter().map(|lift| {
        let habits = attempt_habits(rows, *lift);
        [
            Cell::text(lift.label()),
            Cell::percent(habits.make_rate(0)),
            Cell::percent(habits.make_rate(1)),
            Cell::percent(habits.make_rate(2)),
            Cell::kilograms_changed(habits.jump_1_2),
            Cell::kilograms_changed(habits.jump_2_3),
            Cell::percent(habits.opener_share),
        ]
    });
    Rows::new(columns, habits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::stats::tests::row;
    use meetcal_wire::answers::ByLift;

    #[test]
    fn report_marks_prs_and_cuts_to_since() {
        let rows = vec![
            row(
                "Ada",
                "2024-03-01",
                "M1",
                "Open Women's 64kg",
                63.0,
                [80.0, 85.0, -88.0],
                [100.0, 105.0, 0.0],
            ),
            row(
                "Ada",
                "2025-03-01",
                "M2",
                "Open Women's 64kg",
                63.5,
                [82.0, 86.0, 0.0],
                [102.0, -107.0, 107.0],
            ),
        ];
        let set_by_the_second = PrMarks {
            set: ByLift {
                snatch: vec![1],
                cj: vec![1],
                total: vec![1],
            },
            ..PrMarks::default()
        };
        let report = report("Ada", &rows, &set_by_the_second, Some(2025));
        let json = report.to_json();
        let results = json["results"].as_array().unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["prs"], "S CJ T");
        assert_eq!(results[0]["total"], 193);
        let trend = &json["trend"][0];
        assert_eq!(trend["meets"], 1);
        assert_eq!(trend["bomb_outs"], 0);
        assert_eq!(results[0]["date"], "2025-03-01");
        assert_eq!(trend["first_meet"], "2025-03-01");
        assert_eq!(trend["best_total_date"], "2025-03-01");
        let text = report.to_text();
        assert!(text.contains("Mar 1, 2025"));
        assert!(text.contains("0 of 1"));
    }

    #[test]
    fn a_meet_without_a_recorded_body_weight_shows_a_dash() {
        let rows = vec![row(
            "Ada",
            "2024-03-01",
            "M1",
            "Open Women's 64kg",
            0.0,
            [80.0, 85.0, -88.0],
            [100.0, 105.0, 0.0],
        )];
        let report = report("Ada", &rows, &PrMarks::default(), None);
        assert_eq!(
            report.to_json()["results"][0]["bw"],
            serde_json::Value::Null
        );
        assert!(report.to_text().contains("| —  "));
    }

    #[test]
    fn a_range_with_no_results_says_so() {
        let rows = vec![row(
            "Ada",
            "2024-03-01",
            "M1",
            "Open Women's 64kg",
            63.0,
            [80.0, 85.0, -88.0],
            [100.0, 105.0, 0.0],
        )];
        let report = report("Ada", &rows, &PrMarks::default(), Some(2026));
        assert_eq!(report.to_text(), "No results for Ada in that range.");
        let json = report.to_json();
        assert_eq!(json["results"], serde_json::json!([]));
        assert_eq!(json["trend"], serde_json::json!([]));
        assert_eq!(json["attempts"], serde_json::json!([]));
    }

    #[test]
    fn a_copy_inside_the_date_range_counts_even_if_its_original_is_outside() {
        let rows = crate::utils::performances::sample().divisions;
        for (since, count) in [(None, 3), (Some(2026), 2)] {
            let json = report("Taylor Example", &rows, &PrMarks::default(), since).to_json();
            assert_eq!(json["results"].as_array().unwrap().len(), count);
            assert_eq!(json["trend"][0]["meets"], 2);
            assert_eq!(json["attempts"][0]["2nd_make_rate"], 50);
            assert_eq!(json["attempts"][1]["3rd_make_rate"], 50);
        }
    }

    #[test]
    fn meets_count_meets_not_rows() {
        let entry = |division: &str| {
            row(
                "Ada",
                "2025-03-01",
                "M1",
                division,
                63.0,
                [80.0, 0.0, 0.0],
                [100.0, 0.0, 0.0],
            )
        };
        let rows = vec![entry("Open Women's 64kg"), entry("Junior Women's 64kg")];
        let json = report("Ada", &rows, &PrMarks::default(), None).to_json();
        assert_eq!(json["trend"][0]["meets"], 1);
    }

    #[test]
    fn a_tied_best_total_is_dated_when_it_was_first_set() {
        let lift = |date: &str| {
            row(
                "Carter",
                date,
                date,
                "Open Men's 81kg",
                80.0,
                [93.0, 0.0, 0.0],
                [115.0, 0.0, 0.0],
            )
        };
        let rows = vec![lift("2025-02-01"), lift("2025-03-08"), lift("2026-01-31")];
        let json = report("Carter", &rows, &PrMarks::default(), None).to_json();
        assert_eq!(json["trend"][0]["best_total"], 208);
        assert_eq!(json["trend"][0]["best_total_date"], "2025-02-01");
    }

    #[test]
    fn a_source_error_total_is_not_the_best_or_latest() {
        let lift = |date: &str, snatch: [f64; 3], cj: [f64; 3]| {
            row("Ada", date, "M", "Open Men's 89kg", 88.0, snatch, cj)
        };
        let rows = vec![
            lift("2024-03-01", [70.0, 0.0, 0.0], [90.0, 0.0, 0.0]),
            lift("2025-03-01", [72.0, 0.0, 0.0], [96.0, 0.0, 0.0]),
            lift("2026-03-01", [-63.0, 633.0, 65.0], [90.0, 0.0, 0.0]),
        ];
        let json = report("Ada", &rows, &PrMarks::default(), None).to_json();
        let trend = &json["trend"][0];
        assert_eq!(trend["best_total"], 168);
        assert_eq!(trend["latest_total"], 168);
        assert_eq!(trend["first_to_latest_total"], 8);
    }
}
