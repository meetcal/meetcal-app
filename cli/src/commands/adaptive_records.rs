use anyhow::Result;
use clap::Parser;

use crate::types::lifting_results::AdaptiveRecord;
use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::stats::Gender;
use serde_json::json;

#[derive(Parser)]
#[command(
    name = "adaptive-records",
    after_help = r#"Examples:
  meetcal adaptive-records Women"#
)]
#[command(about = "Search for Adaptive American Records for a gender")]
pub struct AdaptiveArgs {
    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,
}

pub async fn run(args: AdaptiveArgs) -> Result<()> {
    let query_args = json!({ "excludeFederation": "BWL", "gender": args.gender.label() });
    let records: Vec<AdaptiveRecord> = query(queries::ADAPTIVE_RECORDS, &query_args).await?;
    output::emit(report(&records));
    Ok(())
}

pub(crate) fn report(records: &[AdaptiveRecord]) -> Report {
    let columns = [
        column("weight_class", "Weight Class"),
        column("snatch", "Snatch"),
        column("cj", "CJ"),
        column("total", "Total"),
    ];
    let rows = records.iter().map(|record| {
        let [snatch, cj, total] =
            [record.snatch, record.cj, record.total].map(|weight| Cell::if_lifted(weight, "0"));
        [Cell::weight_class(&record.weight_class), snatch, cj, total]
    });
    Report::single("adaptive_records", Rows::new(columns, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classes_show_with_their_unit_in_the_table_and_the_export() {
        let records = vec![AdaptiveRecord {
            weight_class: "+110".into(),
            snatch: 80.0,
            cj: 100.0,
            total: 180.0,
        }];
        let report = report(&records);
        assert_eq!(report.to_json()[0]["weight_class"], "110+kg");
        assert!(report.to_text().contains("| 110+kg "));
    }

    #[test]
    fn a_class_with_no_record_exports_null_and_still_shows_zero() {
        let records = vec![AdaptiveRecord {
            weight_class: "60kg".into(),
            snatch: 80.0,
            cj: 0.0,
            total: 0.0,
        }];
        let report = report(&records);
        assert_eq!(
            report.to_json(),
            serde_json::json!([{ "weight_class": "60kg", "snatch": 80, "cj": null, "total": null }])
        );
        assert!(report.to_text().contains("| 0 "));
    }
}
