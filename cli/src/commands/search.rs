use crate::utils::{
    athletes::{LifterPick, history},
    cell::Cell,
    make_rate::make_rate_tables,
    output::{self, Report, Rows, column},
    performances::one_row_per_performance,
};
use anyhow::Result;
use clap::Parser;
use meetcal_wire::answers::{LiftingResult, PrMarks};

#[derive(Parser)]
#[command(
    name = "search",
    after_help = r#"Examples:
  meetcal search "Maddisen Mohnsen""#
)]
#[command(about = "Search for an athlete's name to see their Comp PRs and Results")]
pub struct SearchArgs {
    #[arg(help = "Athlete name to search for")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[command(flatten)]
    pub pick: LifterPick,
}

pub async fn run(args: SearchArgs) -> Result<()> {
    let history = history(&args.name, &args.pick).await?;
    output::emit(report(&history.rows, &history.prs));
    Ok(())
}

pub(crate) fn report(results: &[LiftingResult], prs: &PrMarks) -> Report {
    let meets = results.iter().map(|meet| {
        let [sn1, sn2, sn3, cj1, cj2, cj3] = meet.attempts().map(Cell::number);
        [
            Cell::text(&meet.meet),
            Cell::text(&meet.date),
            Cell::text(&meet.age),
            sn1,
            sn2,
            sn3,
            cj1,
            cj2,
            cj3,
            Cell::number(meet.total),
        ]
    });
    let columns = [
        column("meet", "Meet"),
        column("date", "Date"),
        column("age", "Age"),
        column("sn1", "Sn1"),
        column("sn2", "Sn2"),
        column("sn3", "Sn3"),
        column("cj1", "CJ1"),
        column("cj2", "CJ2"),
        column("cj3", "CJ3"),
        column("total", "Total"),
    ];

    let prs = get_prs(results, prs);
    let prs = Rows::one(
        [
            column("snatch_pr", "Snatch PR"),
            column("cj_pr", "CJ PR"),
            column("total_pr", "Total PR"),
        ],
        [prs.snatch_best, prs.cj_best, prs.total_best].map(|best| Cell::if_lifted(best, "0")),
    );

    let (by_attempt, by_lift) = make_rate_tables(&one_row_per_performance(results));
    Report::new()
        .table("results", Rows::new(columns, meets))
        .table("prs", prs)
        .table("make_rate_by_attempt", by_attempt)
        .table("make_rate", by_lift)
}

pub(crate) struct PRs {
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total_best: f64,
}

pub(crate) fn get_prs(results: &[LiftingResult], prs: &PrMarks) -> PRs {
    let at = |index: Option<usize>, lift: fn(&LiftingResult) -> f64| {
        index.and_then(|index| results.get(index)).map_or(0.0, lift)
    };
    PRs {
        snatch_best: at(prs.current.snatch, |row| row.snatch_best),
        cj_best: at(prs.current.cj, |row| row.cj_best),
        total_best: at(prs.current.total, |row| row.total),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::stats::tests::raw_row;
    use meetcal_wire::answers::ByLift;

    fn current(snatch: Option<usize>, cj: Option<usize>, total: Option<usize>) -> PrMarks {
        PrMarks {
            current: ByLift { snatch, cj, total },
            ..PrMarks::default()
        }
    }

    #[test]
    fn repeated_divisions_keep_their_pr_indexes_but_share_one_set_of_attempts() {
        let rows = crate::utils::performances::sample().divisions;
        let answer = report(&rows, &current(Some(2), Some(2), Some(2)));
        let json = answer.to_json();
        assert_eq!(json["results"].as_array().unwrap().len(), 3);
        assert_eq!(json["prs"][0]["total_pr"], 200);
        assert_eq!(json["make_rate"][0]["total_make_rate"], 800.0 / 12.0);
        assert!(answer.to_text().contains("66.7%"));
    }

    #[test]
    fn a_lift_never_made_exports_null_and_still_shows_zero() {
        let bombed_every_snatch = raw_row([-60.0, -60.0, -60.0], [85.0, 0.0, 0.0]);
        let report = report(&[bombed_every_snatch], &current(None, Some(0), None));
        let prs = &report.to_json()["prs"][0];
        assert_eq!(prs["snatch_pr"], serde_json::Value::Null);
        assert_eq!(prs["total_pr"], serde_json::Value::Null);
        assert_eq!(prs["cj_pr"], 85);
        assert!(report.to_text().contains("| 0 "));
    }

    #[test]
    fn prs_are_the_lifts_of_the_results_the_server_marks_current() {
        let real = raw_row([60.0, 63.0, 65.0], [85.0, 90.0, 95.0]);
        let typo = raw_row([-63.0, 633.0, 65.0], [85.0, 90.0, -95.0]);
        let prs = get_prs(&[real, typo], &current(Some(0), Some(0), Some(0)));
        assert_eq!(prs.snatch_best, 65.0);
        assert_eq!(prs.total_best, 160.0);
        assert_eq!(get_prs(&[], &current(Some(3), None, None)).snatch_best, 0.0);
    }
}
