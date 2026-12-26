use anyhow::{Result, bail};
use chrono::Utc;
use clap::Parser;

use crate::utils::athletes::{LifterPick, history};
use crate::utils::bests::{YEAR_BESTS_YEARS, cutoff_date};
use crate::utils::cell::Cell;
use crate::utils::format::number;
use crate::utils::meet_names::result_year;
use crate::utils::output::{self, Report, Rows, column, export_only};
use crate::utils::stats::{
    Lift, SINCLAIR_LABEL, chronological, only_unresolved, row_qpoints, row_sinclair, valid_lift,
    valid_total,
};
use meetcal_wire::answers::LiftingResult;
use meetcal_wire::names::fold;

#[derive(Parser)]
#[command(
    name = "h2h",
    after_help = r#"Examples:
  meetcal h2h "Brandon Victorian" "Edward Ginnan""#
)]
#[command(
    about = "Compare two athletes head to head: the meets they both entered, who totalled more at each, and their best lifts all time and over the past year"
)]
pub struct H2hArgs {
    #[arg(help = "First athlete (exact name)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub first: String,

    #[arg(help = "Second athlete (exact name)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub second: String,

    #[arg(help = "The first athlete's lifter id, when their name is shared")]
    #[arg(long, value_name = "ID")]
    pub first_lifter: Option<String>,

    #[arg(help = "The second athlete's lifter id, when their name is shared")]
    #[arg(long, value_name = "ID")]
    pub second_lifter: Option<String>,
}

pub async fn run(args: H2hArgs) -> Result<()> {
    if fold(&args.first) == fold(&args.second) && args.first_lifter == args.second_lifter {
        bail!("Pick two different athletes");
    }
    let pick = |lifter: &Option<String>| LifterPick {
        lifter: lifter.clone(),
        other: false,
    };
    let (first_pick, second_pick) = (pick(&args.first_lifter), pick(&args.second_lifter));
    let (first, second) = tokio::join!(
        history(&args.first, &first_pick),
        history(&args.second, &second_pick)
    );
    let (first, second) = (first?.rows, second?.rows);
    for (name, rows) in [(&args.first, &first), (&args.second, &second)] {
        if !rows.is_empty() && chronological(rows).is_empty() {
            bail!(only_unresolved(name));
        }
    }
    let cutoff = cutoff_date(Utc::now().date_naive(), YEAR_BESTS_YEARS);
    output::emit(report(&first, &second, &cutoff));
    Ok(())
}

#[derive(Debug)]
pub(crate) struct Meeting<'a> {
    pub(crate) first: &'a LiftingResult,
    pub(crate) second: &'a LiftingResult,
}

pub(crate) fn meetings<'a>(
    first: &'a [LiftingResult],
    second: &'a [LiftingResult],
) -> Vec<Meeting<'a>> {
    let second = best_per_meet(second);
    best_per_meet(first)
        .into_iter()
        .filter_map(|a| {
            second
                .iter()
                .find(|b| meet_key(b) == meet_key(a))
                .map(|b| Meeting {
                    first: a,
                    second: b,
                })
        })
        .collect()
}

fn meet_key(row: &LiftingResult) -> (String, String) {
    (fold(&row.meet), result_year(row))
}

fn best_per_meet(rows: &[LiftingResult]) -> Vec<&LiftingResult> {
    let mut best: Vec<&LiftingResult> = Vec::new();
    for row in chronological(rows) {
        match best.iter_mut().find(|kept| meet_key(kept) == meet_key(row)) {
            Some(kept) if row.total > kept.total => *kept = row,
            Some(_) => {}
            None => best.push(row),
        }
    }
    best
}

pub(crate) fn report(first: &[LiftingResult], second: &[LiftingResult], cutoff: &str) -> Report {
    let name_of =
        |rows: &[LiftingResult]| rows.first().map(|row| row.name.clone()).unwrap_or_default();
    let first_name = name_of(first);
    let second_name = name_of(second);
    let meetings = meetings(first, second);

    let (mut first_wins, mut second_wins) = (0, 0);
    let mut compared = Vec::new();
    for meeting in &meetings {
        let (a, b) = (meeting.first.total, meeting.second.total);
        let winner = match (valid_total(meeting.first), valid_total(meeting.second)) {
            (None, _) if a > 0.0 => "Unknown (source error)".into(),
            (_, None) if b > 0.0 => "Unknown (source error)".into(),
            _ if a > b => {
                first_wins += 1;
                first_name.clone()
            }
            _ if b > a => {
                second_wins += 1;
                second_name.clone()
            }
            _ => "Tie".into(),
        };
        let total_in = |lift: &LiftingResult| {
            Cell::number(lift.total).shown_as(format!("{} ({})", number(lift.total), lift.age))
        };
        compared.push([
            Cell::date(&meeting.first.date),
            Cell::text(&meeting.first.meet),
            Cell::text(&first_name),
            total_in(meeting.first),
            Cell::text(&meeting.first.age),
            Cell::text(&second_name),
            total_in(meeting.second),
            Cell::text(&meeting.second.age),
            Cell::text(winner),
            Cell::number((a - b).abs()),
        ]);
    }
    let compared = Rows::new(
        [
            column("date", "Date"),
            column("meet", "Meet"),
            export_only("first_athlete"),
            column("first_total", "First Total").headed(&first_name),
            export_only("first_division"),
            export_only("second_athlete"),
            column("second_total", "Second Total").headed(&second_name),
            export_only("second_division"),
            column("higher_total", "Higher Total"),
            column("margin", "Margin"),
        ],
        compared,
    );

    let mut summary = Vec::new();
    for (name, rows, wins) in [
        (&first_name, first, first_wins),
        (&second_name, second, second_wins),
    ] {
        let rows = chronological(rows);
        let max = |f: fn(&LiftingResult) -> Option<f64>| {
            rows.iter().copied().filter_map(f).fold(0.0, f64::max)
        };
        let best_sinclair = rows
            .iter()
            .copied()
            .filter_map(row_sinclair)
            .fold(None, |best: Option<f64>, s| {
                Some(best.map_or(s, |b| b.max(s)))
            });
        let best_qpoints = rows
            .iter()
            .copied()
            .filter_map(row_qpoints)
            .fold(None, |best: Option<f64>, q| {
                Some(best.map_or(q, |b| b.max(q)))
            });
        let recent = rows
            .iter()
            .copied()
            .filter(|row| row.date.as_str() >= cutoff)
            .filter_map(valid_total)
            .fold(0.0, f64::max);
        summary.push([
            Cell::text(name),
            Cell::count(wins),
            Cell::count(meetings.len()),
            Cell::number(max(|r| valid_lift(r, Lift::Snatch))),
            Cell::number(max(|r| valid_lift(r, Lift::CleanAndJerk))),
            Cell::number(max(valid_total)),
            Cell::points(best_sinclair),
            Cell::points(best_qpoints),
            Cell::number(recent),
        ]);
    }
    let summary = Rows::new(
        [
            column("athlete", "Athlete"),
            column("higher_total_in", "Higher Total In"),
            column("meets_entered_by_both", "Meets Entered By Both"),
            column("best_snatch", "Best Snatch"),
            column("best_cj", "Best C&J"),
            column("best_total", "Best Total"),
            column("best_sinclair", "Best Sinclair").headed(format!("Best {SINCLAIR_LABEL}")),
            column("best_q_points", "Best Q-points"),
            column("past_year_best_total", "Past-Year Best Total"),
        ],
        summary,
    );

    Report::new()
        .titled(format!("HEAD TO HEAD — {first_name} vs {second_name}"))
        .headed("meetings", "MEETS ENTERED BY BOTH", compared)
        .headed("summary", "SUMMARY", summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_result_with_an_unresolved_identity_is_neither_a_meeting_nor_a_best() {
        let raw_row = crate::utils::stats::tests::raw_row;
        let own = raw_row([60.0, 63.0, 0.0], [75.0, 80.0, 0.0]);
        let mut unresolved = raw_row([105.0, 111.0, 0.0], [130.0, 140.0, 0.0]);
        unresolved.identity_conflict = true;
        let json = report(&[unresolved.clone()], &[own, unresolved], "2000-01-01").to_json();
        assert_eq!(json["meetings"].as_array().map(Vec::len), Some(0));
        assert_eq!(json["summary"][1]["best_total"], 143);
    }
    use crate::utils::stats::tests::row;

    #[test]
    fn meetings_are_shared_meets_and_totals_decide_them() {
        let a = vec![
            row(
                "Ada",
                "2025-03-01",
                "Open A",
                "Open Women's 64kg",
                63.0,
                [80.0, 0.0, 0.0],
                [100.0, 0.0, 0.0],
            ),
            row(
                "Ada",
                "2025-06-01",
                "Nationals",
                "Open Women's 64kg",
                63.0,
                [85.0, 0.0, 0.0],
                [105.0, 0.0, 0.0],
            ),
        ];
        let b = vec![
            row(
                "Bea",
                "2025-06-01",
                "nationals",
                "Open Women's 64kg",
                64.0,
                [84.0, 0.0, 0.0],
                [110.0, 0.0, 0.0],
            ),
            row(
                "Bea",
                "2025-09-01",
                "Open B",
                "Open Women's 64kg",
                64.0,
                [90.0, 0.0, 0.0],
                [115.0, 0.0, 0.0],
            ),
        ];
        assert_eq!(meetings(&a, &b).len(), 1);
        let json = report(&a, &b, "2025-01-01").to_json();
        let meeting = &json["meetings"][0];
        assert_eq!(meeting["date"], "2025-06-01");
        assert_eq!(meeting["first_athlete"], "Ada");
        assert_eq!(meeting["first_total"], 190);
        assert_eq!(meeting["first_division"], "Open Women's 64kg");
        assert_eq!(meeting["second_athlete"], "Bea");
        assert_eq!(meeting["second_total"], 194);
        assert_eq!(meeting["higher_total"], "Bea");
        assert_eq!(meeting["margin"], 4);
        assert_eq!(json["summary"][1]["higher_total_in"], 1);
        assert_eq!(json["summary"][1]["meets_entered_by_both"], 1);
        assert_eq!(json["summary"][1]["best_total"], 205);
    }

    #[test]
    fn a_source_error_decides_no_meeting_and_sets_no_best() {
        let a = vec![row(
            "Ada",
            "2026-04-04",
            "Showdown",
            "Open Men's 89kg",
            88.0,
            [-63.0, 633.0, 65.0],
            [85.0, 90.0, -95.0],
        )];
        let b = vec![row(
            "Bea",
            "2026-04-04",
            "Showdown",
            "Open Men's 89kg",
            88.0,
            [100.0, 0.0, 0.0],
            [120.0, 0.0, 0.0],
        )];
        let json = report(&a, &b, "2026-01-01").to_json();
        assert_eq!(
            json["meetings"][0]["higher_total"],
            "Unknown (source error)"
        );
        assert_eq!(json["summary"][0]["higher_total_in"], 0);
        assert_eq!(json["summary"][0]["meets_entered_by_both"], 1);
        assert_eq!(json["summary"][0]["best_snatch"], 0);
        assert_eq!(json["summary"][0]["best_total"], 0);
        assert_eq!(json["summary"][1]["best_total"], 220);
    }

    #[test]
    fn athletes_lifting_on_different_days_of_one_meet_met() {
        let lift = |name: &str, date: &str, meet: &str, age: &str, cj: f64| {
            row(
                name,
                date,
                meet,
                age,
                88.0,
                [140.0, 0.0, 0.0],
                [cj, 0.0, 0.0],
            )
        };
        let nationals = "2025 USA Weightlifting National Championships";
        let a = vec![
            lift("Ada", "2025-06-28", nationals, "Open Men's 89kg", 180.0),
            lift("Ada", "2025-06-28", nationals, "Junior Men's 89kg", 180.0),
            lift(
                "Ada",
                "2024-03-16",
                "Leprechaun Lift-off",
                "Open Men's 89kg",
                170.0,
            ),
        ];
        let b = vec![
            lift("Bo", "2025-06-27", nationals, "Open Men's 89kg", 185.0),
            lift(
                "Bo",
                "2025-03-15",
                "Leprechaun Lift-off",
                "Open Men's 89kg",
                170.0,
            ),
        ];
        let found = meetings(&a, &b);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].second.date, "2025-06-27");
        let json = report(&a, &b, "2025-01-01").to_json();
        assert_eq!(json["summary"][1]["higher_total_in"], 1);
    }
}
