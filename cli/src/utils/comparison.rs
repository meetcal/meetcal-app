use comfy_table::Table;

use crate::types::group::GroupYear;
use crate::types::wrapped::WrappedStats;
use crate::utils::format::number;

#[derive(Debug, PartialEq)]
pub(crate) struct MetricComparison {
    pub(crate) label: &'static str,
    pub(crate) previous: f64,
    pub(crate) current: f64,
    pub(crate) percent_change: Option<f64>,
    pub(crate) unit: MetricUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MetricUnit {
    Count,
    Kilograms,
    Percent,
}

pub(crate) struct YearFigures {
    pub(crate) weight_lifted: f64,
    pub(crate) meets: usize,
    pub(crate) make_rate: f64,
    pub(crate) best_snatch: f64,
    pub(crate) best_cj: f64,
    pub(crate) best_total: f64,
    pub(crate) average_total: f64,
}

impl From<&WrappedStats> for YearFigures {
    fn from(stats: &WrappedStats) -> Self {
        Self {
            weight_lifted: stats.total_weight_lifted,
            meets: stats.total_meets,
            make_rate: stats.make_percentage,
            best_snatch: stats.best_snatch,
            best_cj: stats.best_clean_jerk,
            best_total: stats.best_total,
            average_total: stats.average_total,
        }
    }
}

pub(crate) fn comparisons(previous: &YearFigures, current: &YearFigures) -> Vec<MetricComparison> {
    [
        (
            "Total Weight Lifted",
            previous.weight_lifted,
            current.weight_lifted,
            MetricUnit::Kilograms,
        ),
        (
            "Meets",
            previous.meets as f64,
            current.meets as f64,
            MetricUnit::Count,
        ),
        (
            "Make Rate",
            previous.make_rate,
            current.make_rate,
            MetricUnit::Percent,
        ),
        (
            "Best Snatch",
            previous.best_snatch,
            current.best_snatch,
            MetricUnit::Kilograms,
        ),
        (
            "Best C&J",
            previous.best_cj,
            current.best_cj,
            MetricUnit::Kilograms,
        ),
        (
            "Best Total",
            previous.best_total,
            current.best_total,
            MetricUnit::Kilograms,
        ),
        (
            "Average Total",
            previous.average_total,
            current.average_total,
            MetricUnit::Kilograms,
        ),
    ]
    .into_iter()
    .map(|(label, previous, current, unit)| MetricComparison {
        label,
        previous,
        current,
        percent_change: percent_change(current, previous),
        unit,
    })
    .collect()
}

pub(crate) fn percent_change(current: f64, previous: f64) -> Option<f64> {
    if !current.is_finite() || !previous.is_finite() || previous == 0.0 {
        None
    } else {
        Some((current - previous) / previous * 100.0)
    }
}

pub(crate) fn printed(metrics: Vec<MetricComparison>) -> Vec<[String; 4]> {
    metrics
        .into_iter()
        .map(|metric| {
            [
                metric.label.to_string(),
                format_metric(metric.previous, metric.unit),
                format_metric(metric.current, metric.unit),
                metric
                    .percent_change
                    .map(|value| format!("{value:+.1}%"))
                    .unwrap_or_else(|| "N/A".to_string()),
            ]
        })
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct YearsWithResults {
    pub(crate) previous: bool,
    pub(crate) current: bool,
}

pub(crate) fn comparison_tables(
    previous_year: i32,
    current_year: i32,
    rows: Vec<[String; 4]>,
    with_results: YearsWithResults,
) -> (Table, Table) {
    let exported = |value: String, has_results: bool| {
        if has_results { value } else { String::new() }
    };
    let mut table = Table::new();
    table.set_header(vec![
        "Metric".to_string(),
        previous_year.to_string(),
        current_year.to_string(),
        "% Difference".to_string(),
    ]);
    let mut data = Table::new();
    data.set_header(vec![
        "Metric",
        "Previous Year",
        "Previous",
        "Current Year",
        "Current",
        "% Difference",
    ]);
    for [label, previous, current, difference] in rows {
        table.add_row(vec![
            label.clone(),
            previous.clone(),
            current.clone(),
            difference.clone(),
        ]);
        data.add_row(vec![
            label,
            previous_year.to_string(),
            exported(previous, with_results.previous),
            current_year.to_string(),
            exported(current, with_results.current),
            exported(difference, with_results.previous && with_results.current),
        ]);
    }
    (table, data)
}

pub(crate) fn format_metric(value: f64, unit: MetricUnit) -> String {
    match unit {
        MetricUnit::Count => format!("{value:.0}"),
        MetricUnit::Kilograms => format!("{}kg", number(value)),
        MetricUnit::Percent => format!("{value:.1}%"),
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_positive_negative_and_unchanged_percent_changes() {
        assert_eq!(percent_change(120.0, 100.0), Some(20.0));
        assert_eq!(percent_change(80.0, 100.0), Some(-20.0));
        assert_eq!(percent_change(100.0, 100.0), Some(0.0));
    }

    #[test]
    fn zero_or_invalid_baseline_has_no_percent_change() {
        assert_eq!(percent_change(100.0, 0.0), None);
        assert_eq!(percent_change(f64::NAN, 100.0), None);
        assert_eq!(percent_change(100.0, f64::INFINITY), None);
    }
}
