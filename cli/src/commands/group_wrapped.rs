use anyhow::{Result, bail};
use clap::Parser;

use crate::types::group::GroupYear;
use crate::utils::cell::Cell;
use crate::utils::filters::current_year;
use crate::utils::groups::{Group, year_of, years};
use crate::utils::output::{self, Report, Rows, column};

#[derive(Parser)]
#[command(
    name = "club-wrapped",
    after_help = r#"Examples:
  meetcal club-wrapped "Columbus Weightlifting"
  meetcal club-wrapped "Columbus Weightlifting" --year 2025"#
)]
#[command(about = "Show a club's calendar year in lifting")]
pub struct ClubWrappedArgs {
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub club: String,

    #[arg(help = "Calendar year to summarize (defaults to the current year)")]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: Option<i32>,
}

#[derive(Parser)]
#[command(
    name = "wso-wrapped",
    after_help = r#"Examples:
  meetcal wso-wrapped Carolina
  meetcal wso-wrapped Carolina --year 2026"#
)]
#[command(about = "Show a WSO's calendar year in lifting")]
pub struct WsoWrappedArgs {
    #[arg(help = "Weightlifting State Organization")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: String,

    #[arg(help = "Calendar year to summarize (defaults to the current year)")]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: Option<i32>,
}

pub async fn run_club(args: ClubWrappedArgs) -> Result<()> {
    run(Group::Club(&args.club), args.year).await
}

pub async fn run_wso(args: WsoWrappedArgs) -> Result<()> {
    run(Group::Wso(&args.wso), args.year).await
}

async fn run(group: Group<'_>, year: Option<i32>) -> Result<()> {
    let year = year.unwrap_or_else(current_year);
    let years = years(group, year, year).await?;
    let Some(stats) = year_of(&years, year) else {
        bail!("No results found for {} in {year}", group.described());
    };
    output::emit(group_wrapped_report(
        group.label(),
        group.name(),
        year,
        stats,
    ));
    Ok(())
}

pub(crate) fn group_wrapped_report(
    group_kind: &str,
    group_name: &str,
    year: i32,
    stats: &GroupYear,
) -> Report {
    let overview = Rows::one(
        [
            column("athletes", "Athletes"),
            column("meets", "Meets"),
            column("make_rate", "Make Rate"),
            column("average_total", "Average Total"),
        ],
        [
            Cell::count(stats.athletes),
            Cell::count(stats.meets),
            Cell::percent(stats.make_rate),
            Cell::kilograms(stats.average_total),
        ],
    );
    let lifts = Rows::one(
        [
            column("total_weight_lifted", "Total Weight Lifted"),
            column("best_snatch", "Best Snatch"),
            column("best_cj", "Best C&J"),
            column("best_total", "Best Total"),
        ],
        [
            stats.weight_lifted,
            stats.best_snatch,
            stats.best_cj,
            stats.best_total,
        ]
        .map(Cell::kilograms),
    );
    let top = Rows::one(
        [column("top_meet", "Top Meet (Best Total)")],
        [Cell::text_or_na(stats.top_meet.as_deref())],
    );

    Report::new()
        .titled(format!(
            "{year} {} WRAPPED — {group_name}",
            group_kind.to_uppercase()
        ))
        .table("overview", overview)
        .table("lifts", lifts)
        .table("top_meet", top)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn year(label: &str, athletes: usize) -> GroupYear {
        GroupYear {
            year: label.to_string(),
            athletes,
            meets: 2,
            results: 3,
            make_rate: Some(75.0),
            weight_lifted: 900.0,
            best_snatch: 80.0,
            best_cj: 100.0,
            best_total: 180.0,
            average_total: 172.5,
            top_meet: Some("Meet One".to_string()),
            total_prs: 1,
            medals: None,
        }
    }

    #[test]
    fn group_wrapped_report_uses_only_meaningful_group_metrics() {
        let report = group_wrapped_report("Club", "Test Club", 2026, &year("2026", 1)).to_text();
        assert!(report.contains("2026 CLUB WRAPPED — Test Club"));
        assert!(report.contains("Top Meet (Best Total)"));
    }
}
