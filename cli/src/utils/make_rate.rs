use crate::types::lifting_results::LiftingResults;
use crate::utils::cell::Cell;
use crate::utils::output::{Rows, column};
use crate::utils::stats::{Lift, attempt_habits};

pub(crate) fn make_rate_tables(rows: &[&LiftingResults]) -> (Rows, Rows) {
    let snatch = attempt_habits(rows, Lift::Snatch);
    let cj = attempt_habits(rows, Lift::CleanAndJerk);

    let by_attempt = Rows::one(
        [
            column("sn1_make_rate", "Sn1 Make Rate"),
            column("sn2", "Sn2"),
            column("sn3", "Sn3"),
            column("cj1", "CJ1"),
            column("cj2", "CJ2"),
            column("cj3", "CJ3"),
        ],
        [
            (&snatch, 0),
            (&snatch, 1),
            (&snatch, 2),
            (&cj, 0),
            (&cj, 1),
            (&cj, 2),
        ]
        .map(|(habits, attempt)| Cell::percent(habits.make_rate(attempt))),
    );

    let rate = |made: usize, taken: usize| (taken > 0).then(|| made as f64 * 100.0 / taken as f64);
    let sum = |counts: [usize; 3]| counts.iter().sum::<usize>();
    let (snatch_made, snatch_taken) = (sum(snatch.made), sum(snatch.taken));
    let (cj_made, cj_taken) = (sum(cj.made), sum(cj.taken));

    let by_lift = Rows::one(
        [
            column("snatch_make_rate", "Snatch Make Rate"),
            column("cj_make_rate", "CJ Make Rate"),
            column("total_make_rate", "Total Make Rate"),
        ],
        [
            rate(snatch_made, snatch_taken),
            rate(cj_made, cj_taken),
            rate(snatch_made + cj_made, snatch_taken + cj_taken),
        ]
        .map(Cell::percent),
    );

    (by_attempt, by_lift)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::output::Report;
    use crate::utils::stats::tests::row;

    #[test]
    fn untaken_attempts_are_not_makes() {
        let rows = [row(
            "A",
            "2026-01-01",
            "M",
            "Open Men's 89kg",
            88.0,
            [100.0, -105.0, 0.0],
            [130.0, 0.0, 0.0],
        )];
        let (by_attempt, by_lift) = make_rate_tables(&rows.iter().collect::<Vec<_>>());
        let report = Report::new()
            .table("by_attempt", by_attempt)
            .table("by_lift", by_lift);
        let json = report.to_json();
        assert_eq!(json["by_attempt"][0]["sn2"], 0);
        assert_eq!(json["by_attempt"][0]["sn3"], serde_json::Value::Null);
        assert_eq!(json["by_lift"][0]["snatch_make_rate"], 50);
        assert_eq!(json["by_lift"][0]["total_make_rate"], 2.0 * 100.0 / 3.0);
        assert!(report.to_text().contains("66.7%"));
    }

    #[test]
    fn no_rows_make_no_rate() {
        let (_, by_lift) = make_rate_tables(&[]);
        let json = Report::single("by_lift", by_lift).to_json();
        assert_eq!(json[0]["total_make_rate"], serde_json::Value::Null);
        assert!(
            !Report::single("t", make_rate_tables(&[]).1)
                .to_text()
                .contains("NaN")
        );
    }
}
