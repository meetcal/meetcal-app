use anyhow::{Result, bail};
use comfy_table::Table;
use serde_json::{Map, Value};

use crate::commands::compare::{
    MetricComparison, MetricUnit, YearFigures, YearsWithResults, comparison_tables, comparisons,
    percent_change, printed,
};
use crate::types::group::{GroupYear, GroupYears};
use crate::utils::backend::functions;
use crate::utils::filters::year_range;
use crate::utils::format::number;
use crate::utils::groups::Group;
use crate::utils::output::{self, Report};

async fn years(group: Group<'_>, first: i32, last: i32) -> Result<Vec<GroupYear>> {
    let mut fields = Map::new();
    fields.insert("from".into(), Value::String(year_range(first).0));
    fields.insert("to".into(), Value::String(year_range(last).1));
    let answer: GroupYears = group
        .ask(
            functions::GROUP_YEARS,
            fields,
            "Reading the group's results on MeetCal",
        )
        .await?;
    Ok(answer.years)
}

fn year_of(years: &[GroupYear], year: i32) -> Option<&GroupYear> {
    let label = format!("{year:04}");
    years.iter().find(|answered| answered.year == label)
}

pub(crate) async fn run_wrapped(group: Group<'_>, year: i32) -> Result<()> {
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

pub(crate) async fn run_compare(group: Group<'_>, current_year: i32) -> Result<()> {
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

impl From<&GroupYear> for YearFigures {
    fn from(stats: &GroupYear) -> Self {
        Self {
            weight_lifted: stats.weight_lifted,
            meets: stats.meets,
            make_rate: stats.make_rate,
            best_snatch: stats.best_snatch,
            best_cj: stats.best_cj,
            best_total: stats.best_total,
            average_total: stats.average_total,
        }
    }
}

fn group_comparisons(previous: &GroupYear, current: &GroupYear) -> Vec<MetricComparison> {
    let (before, now) = (previous.athletes as f64, current.athletes as f64);
    let mut metrics = vec![MetricComparison {
        label: "Athletes",
        previous: before,
        current: now,
        percent_change: percent_change(now, before),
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
    let rows = printed(group_comparisons(previous, current));
    let with_results = YearsWithResults {
        previous: previous.athletes > 0,
        current: current.athletes > 0,
    };
    let (table, data) = comparison_tables(previous_year, current_year, rows, with_results);
    Report::new()
        .table_with_data("comparison", table, data)
        .titled(format!(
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
    fn a_year_is_found_by_its_four_digits() {
        let years = [year("2025", 1), year("2026", 2)];
        assert_eq!(year_of(&years, 2026).map(|found| found.athletes), Some(2));
        assert_eq!(year_of(&years, 2024), None);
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
    fn a_comparison_starts_with_the_athletes_and_their_change() {
        let metrics = group_comparisons(&year("2025", 1), &year("2026", 2));
        assert_eq!(metrics[0].label, "Athletes");
        assert_eq!(metrics[0].percent_change, Some(100.0));
        assert_eq!(metrics.len(), 8);
    }

    #[test]
    fn group_wrapped_report_uses_only_meaningful_group_metrics() {
        let report = group_wrapped_report("Club", "Test Club", 2026, &year("2026", 1)).to_text();
        assert!(report.contains("2026 CLUB WRAPPED — Test Club"));
        assert!(report.contains("Top Meet (Best Total)"));
    }
}
