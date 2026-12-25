use anyhow::{Result, bail};
use clap::Parser;

use crate::types::group::GroupYear;
use crate::utils::comparison::{
    ComparedYear, MetricComparison, MetricUnit, comparison_rows, comparisons, percent_change,
};
use crate::utils::filters::current_year;
use crate::utils::groups::{Group, year_of, years};
use crate::utils::output::{self, Report};

#[derive(Parser)]
#[command(
    name = "club-compare",
    after_help = r#"Examples:
  meetcal club-compare "POWER AND GRACE PERFORMANCE.""#
)]
#[command(about = "Compare a club's current calendar year with the previous calendar year")]
pub struct ClubCompareArgs {
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub club: String,
}

#[derive(Parser)]
#[command(
    name = "wso-compare",
    after_help = r#"Examples:
  meetcal wso-compare Carolina"#
)]
#[command(about = "Compare a WSO's current calendar year with the previous calendar year")]
pub struct WsoCompareArgs {
    #[arg(help = "Weightlifting State Organization")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: String,
}

pub async fn run_club(args: ClubCompareArgs) -> Result<()> {
    run(Group::Club(&args.club)).await
}

pub async fn run_wso(args: WsoCompareArgs) -> Result<()> {
    run(Group::Wso(&args.wso)).await
}

async fn run(group: Group<'_>) -> Result<()> {
    let current_year = current_year();
    let previous_year = current_year - 1;
    let years = years(group, previous_year, current_year).await?;
    let (previous, current) = (
        year_of(&years, previous_year),
        year_of(&years, current_year),
    );
    if previous.is_none() && current.is_none() {
        bail!(
            "No results found for {} in {previous_year} or {current_year}",
            group.described()
        );
    }
    let no_results = GroupYear::default();
    output::emit(group_comparison_report(
        group.label(),
        group.name(),
        (previous_year, previous.unwrap_or(&no_results)),
        (current_year, current.unwrap_or(&no_results)),
    ));
    Ok(())
}

fn group_comparisons(previous: &GroupYear, current: &GroupYear) -> Vec<MetricComparison> {
    let (before, now) = (previous.athletes as f64, current.athletes as f64);
    let mut metrics = vec![MetricComparison {
        label: "Athletes",
        previous: Some(before),
        current: Some(now),
        percent_change: percent_change(Some(now), Some(before)),
        unit: MetricUnit::Count,
    }];
    metrics.extend(comparisons(&previous.into(), &current.into()));
    metrics
}

pub(crate) fn group_comparison_report(
    group_kind: &str,
    group_name: &str,
    (previous_year, previous): (i32, &GroupYear),
    (current_year, current): (i32, &GroupYear),
) -> Report {
    let compared = |year: i32, results: usize| ComparedYear {
        year,
        has_results: results > 0,
    };
    let rows = comparison_rows(
        &compared(previous_year, previous.athletes),
        &compared(current_year, current.athletes),
        group_comparisons(previous, current),
    );
    Report::single("comparison", rows).titled(format!(
        "{} — {group_name}\n{previous_year} VS {current_year} CALENDAR YEAR",
        group_kind.to_uppercase()
    ))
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
    fn a_year_with_no_results_exports_null_for_its_values_and_the_difference() {
        let exported = group_comparison_report(
            "Club",
            "Test Club",
            (2025, &year("2025", 1)),
            (2026, &GroupYear::default()),
        )
        .to_json();

        let metrics = exported.as_array().unwrap();
        assert!(!metrics.is_empty());
        for metric in metrics {
            assert_ne!(metric["previous"], serde_json::Value::Null, "{metric}");
            assert_eq!(metric["current"], serde_json::Value::Null, "{metric}");
            assert_eq!(metric["difference"], serde_json::Value::Null, "{metric}");
        }
    }

    #[test]
    fn a_year_without_a_recorded_attempt_has_no_make_rate_to_compare() {
        let mut unrecorded = year("2026", 1);
        unrecorded.make_rate = None;
        let report =
            group_comparison_report("Club", "C", (2025, &year("2025", 1)), (2026, &unrecorded));
        let exported = report.to_json();
        let rate = exported
            .as_array()
            .unwrap()
            .iter()
            .find(|metric| metric["metric"] == "Make Rate")
            .unwrap();
        assert_eq!(rate["previous"], 75);
        assert_eq!(rate["current"], serde_json::Value::Null);
        assert_eq!(rate["difference"], serde_json::Value::Null);
        let text = report.to_text();
        let shown = text.lines().find(|line| line.contains("Make Rate"));
        assert!(
            shown.is_some_and(|line| line.contains("75.0%") && line.matches("N/A").count() == 2),
            "{text}"
        );
    }

    #[test]
    fn a_comparison_starts_with_the_athletes_and_their_change() {
        let metrics = group_comparisons(&year("2025", 1), &year("2026", 2));
        assert_eq!(metrics[0].label, "Athletes");
        assert_eq!(metrics[0].percent_change, Some(100.0));
        assert_eq!(metrics.len(), 8);
    }
}
