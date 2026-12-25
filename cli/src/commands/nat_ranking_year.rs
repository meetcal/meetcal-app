use anyhow::{Result, bail};
use clap::Parser;
use comfy_table::Table;
use serde::Deserialize;

use crate::utils::backend::{queries, query};
use crate::utils::output::{self, Report};
use serde_json::json;

#[derive(Debug, Deserialize)]
pub(crate) struct NatRankingYear {
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) total: f64,
}

#[derive(Parser)]
#[command(after_help = r#"Examples:
  meetcal nat-ranking-year "Junior Women's 77kg" --federation USAW --year 2025"#)]
#[command(
    about = "Show a division's national rankings within one calendar year, with the date of each best"
)]
pub struct NatRankingsYearArgs {
    #[arg(help = "Division to rank, e.g. \"Junior Women's 77kg\" or \"Open Men's 89kg\"")]
    pub weight_class: String,

    #[arg(help = "Federation: USAW or USAMW")]
    #[arg(long, short = 'f')]
    pub federation: String,

    #[arg(help = "Calendar year to rank, e.g. 2025")]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: i32,
}

pub async fn run(args: NatRankingsYearArgs) -> Result<()> {
    let class = args.weight_class;
    let federation = args.federation.to_ascii_uppercase();
    let year = args.year.to_string();

    let query_args = json!({ "ageCategory": class, "federation": federation, "year": year });
    let rankings: Vec<NatRankingYear> =
        query(queries::NATIONAL_RANKINGS_BY_YEAR, &query_args).await?;
    if rankings.is_empty() {
        bail!("No national rankings for \"{class}\" with --federation {federation} --year {year}.");
    }
    output::emit(report(rankings));

    Ok(())
}

pub(crate) fn report(rankings: Vec<NatRankingYear>) -> Report {
    let mut table = Table::new();
    table.set_header(vec!["Rank", "Name", "Total", "Meet Date"]);
    for (rank, row) in (1..).zip(rankings) {
        table.add_row(vec![
            rank.to_string(),
            row.name,
            row.total.to_string(),
            row.date,
        ]);
    }
    Report::single("national_rankings", table)
}
