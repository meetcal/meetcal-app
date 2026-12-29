use anyhow::{Result, bail};
use clap::Parser;

use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::output::{self, Report, Rows, column};
use meetcal_wire::answers::NationalRanking;
use serde_json::json;

#[derive(Parser)]
#[command(
    name = "nat-rankings",
    after_help = r#"Examples:
  meetcal nat-rankings "Junior Women's 77kg" --federation USAW"#
)]
#[command(
    about = "Show a division's national rankings: each athlete's best total (see nat-ranking-year for one calendar year)"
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
    let rankings: Vec<NationalRanking> = query(queries::NATIONAL_RANKINGS, &query_args).await?;
    if rankings.is_empty() {
        bail!("No national rankings for \"{class}\" with --federation {federation}.");
    }
    output::emit(report(rankings));

    Ok(())
}

pub(crate) fn report(rankings: Vec<NationalRanking>) -> Report {
    let columns = [
        column("rank", "Rank"),
        column("name", "Name"),
        column("total", "Total"),
    ];
    let rows = rankings.into_iter().map(|row| {
        [
            Cell::count(row.rank),
            Cell::text(row.name),
            Cell::number(row.total),
        ]
    });
    Report::single("national_rankings", Rows::new(columns, rows))
}
