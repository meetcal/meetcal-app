use anyhow::{Result, bail};
use clap::Parser;
use comfy_table::Table;
use serde::Deserialize;

use crate::utils::backend::{queries, query};
use crate::utils::output::{self, Report};
use serde_json::json;

#[derive(Debug, Deserialize)]
pub(crate) struct NatRanking {
    pub(crate) name: String,
    pub(crate) total: f64,
}

#[derive(Parser)]
#[command(
    name = "nat-rankings",
    after_help = r#"Examples:
  meetcal nat-rankings "Junior Women's 77kg" --federation USAW"#
)]
#[command(
    about = "Show a division's national rankings: each lifter's best total (see nat-ranking-year for one calendar year)"
)]
pub struct NatRankingsArgs {
    #[arg(help = "Division to rank, e.g. \"Junior Women's 77kg\" or \"Open Men's 89kg\"")]
    pub weight_class: String,

    #[arg(help = "Federation: USAW or USAMW")]
    #[arg(long, short = 'f')]
    pub federation: String,
}

pub async fn run(args: NatRankingsArgs) -> Result<()> {
    let class = args.weight_class;
    let federation = args.federation.to_ascii_uppercase();

    let query_args = json!({ "ageCategory": class, "federation": federation });
    let rankings: Vec<NatRanking> = query(queries::NATIONAL_RANKINGS, &query_args).await?;
    if rankings.is_empty() {
        bail!("No national rankings for \"{class}\" with --federation {federation}.");
    }
    output::emit(report(rankings));

    Ok(())
}

pub(crate) fn report(rankings: Vec<NatRanking>) -> Report {
    let mut table = Table::new();
    table.set_header(vec!["Rank", "Name", "Total"]);
    for (rank, row) in (1..).zip(rankings) {
        table.add_row(vec![rank.to_string(), row.name, row.total.to_string()]);
    }
    Report::single("national_rankings", table)
}

#[cfg(test)]
mod test {
    use super::*;

    const JSON: &str = r#"[
        {
            "name": "Maddisen",
            "total": 140
        },
        {
            "name": "Nikki",
            "total": 130
        }
    ]"#;

    #[test]
    fn parse_backend_response() {
        let rows: Vec<NatRanking> = serde_json::from_str(JSON).unwrap();

        assert_eq!(rows.len(), 2);

        let row = &rows[0];
        assert_eq!(row.name, "Maddisen");
        assert_eq!(row.total, 140.0);
    }

    #[test]
    fn sorting() {
        let mut rows: Vec<NatRanking> = serde_json::from_str(JSON).unwrap();
        rows.sort_by(|a, b| b.total.total_cmp(&a.total));

        assert_eq!(rows[0].name, "Maddisen");
        assert_eq!(rows[0].total, 140.0);
        assert_eq!(rows[1].name, "Nikki");
        assert_eq!(rows[1].total, 130.0);
    }

    #[test]
    fn rejects_missing_field() {
        let bad_json = r#"[
            {
                "name": "Maddisen"
            }
        ]"#;

        let result: Result<Vec<NatRanking>, _> = serde_json::from_str(bad_json);
        assert!(result.is_err());
    }
}
