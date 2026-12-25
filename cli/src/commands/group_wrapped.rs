use anyhow::{Result, bail};
use clap::Parser;
use comfy_table::Table;

use crate::types::group::GroupYear;
use crate::utils::filters::current_year;
use crate::utils::format::number;
use crate::utils::groups::{Group, year_of, years};
use crate::utils::output::{self, Report};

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
    let mut overview = Table::new();
    overview.set_header(vec!["Athletes", "Meets", "Make Rate", "Average Total"]);
    overview.add_row(vec![
        stats.athletes.to_string(),
        stats.meets.to_string(),
        format!("{:.1}%", stats.make_rate),
        format!("{}kg", number(stats.average_total)),
    ]);

    let mut lifts = Table::new();
    lifts.set_header(vec![
        "Total Weight Lifted",
        "Best Snatch",
        "Best C&J",
        "Best Total",
    ]);
    lifts.add_row(vec![
        format!("{}kg", number(stats.weight_lifted)),
        format!("{}kg", number(stats.best_snatch)),
        format!("{}kg", number(stats.best_cj)),
        format!("{}kg", number(stats.best_total)),
    ]);

    let mut top = Table::new();
    top.set_header(vec!["Top Meet (Best Total)"]);
    top.add_row(vec![
        stats.top_meet.clone().unwrap_or_else(|| "N/A".to_string()),
    ]);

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
            make_rate: 75.0,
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
