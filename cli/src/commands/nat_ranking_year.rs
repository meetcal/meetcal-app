use anyhow::{Result, bail};
use clap::Parser;

use crate::types::rankings::NatRankingYear;
use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::output::{self, Report, Rows, column};
use serde_json::json;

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
    let columns = [
        column("rank", "Rank"),
        column("name", "Name"),
        column("total", "Total"),
        column("meet_date", "Meet Date"),
    ];
    let rows = (1..).zip(rankings).map(|(rank, row)| {
        [
            Cell::count(rank),
            Cell::text(row.name),
            Cell::number(row.total),
            Cell::text(row.date),
        ]
    });
    Report::single("national_rankings", Rows::new(columns, rows))
}
