use crate::types::group::GroupYear;
use crate::types::wrapped::WrappedStats;
use crate::utils::cell::Cell;
use crate::utils::format::number;
use crate::utils::output::{Rows, column, export_only};

#[derive(Debug, PartialEq)]
pub(crate) struct MetricComparison {
    pub(crate) label: &'static str,
    pub(crate) previous: Option<f64>,
    pub(crate) current: Option<f64>,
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
    pub(crate) make_rate: Option<f64>,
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
            make_rate: Some(stats.make_percentage),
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
            Some(previous.weight_lifted),
            Some(current.weight_lifted),
            MetricUnit::Kilograms,
        ),
        (
            "Meets",
            Some(previous.meets as f64),
            Some(current.meets as f64),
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
            Some(previous.best_snatch),
            Some(current.best_snatch),
            MetricUnit::Kilograms,
        ),
        (
            "Best C&J",
            Some(previous.best_cj),
            Some(current.best_cj),
            MetricUnit::Kilograms,
        ),
        (
            "Best Total",
            Some(previous.best_total),
            Some(current.best_total),
            MetricUnit::Kilograms,
        ),
        (
            "Average Total",
            Some(previous.average_total),
            Some(current.average_total),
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

pub(crate) fn percent_change(current: Option<f64>, previous: Option<f64>) -> Option<f64> {
    let (current, previous) = (current?, previous?);
    (current.is_finite() && previous.is_finite() && previous != 0.0)
        .then(|| (current - previous) / previous * 100.0)
}

pub(crate) struct ComparedYear {
    pub(crate) year: i32,
    pub(crate) has_results: bool,
}

pub(crate) fn comparison_rows(
    previous: &ComparedYear,
    current: &ComparedYear,
    metrics: Vec<MetricComparison>,
) -> Rows {
    let columns = [
        column("metric", "Metric"),
        export_only("previous_year"),
        column("previous", "Previous").headed(previous.year.to_string()),
        export_only("current_year"),
        column("current", "Current").headed(current.year.to_string()),
        column("difference", "% Difference"),
    ];
    let figure = |value: Option<f64>, unit: MetricUnit, has_results: bool| {
        let shown = value.map_or_else(|| "N/A".to_string(), |value| format_metric(value, unit));
        Cell::optional(value.filter(|_| has_results)).shown_as(shown)
    };
    let year = |compared: &ComparedYear| Cell::year(&compared.year.to_string());
    let both = previous.has_results && current.has_results;
    let rows = metrics.into_iter().map(|metric| {
        [
            Cell::text(metric.label),
            year(previous),
            figure(metric.previous, metric.unit, previous.has_results),
            year(current),
            figure(metric.current, metric.unit, current.has_results),
            Cell::optional(metric.percent_change.filter(|_| both)).shown_as(
                metric
                    .percent_change
                    .map_or_else(|| "N/A".to_string(), |change| format!("{change:+.1}%")),
            ),
        ]
    });
    Rows::new(columns, rows)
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
        assert_eq!(percent_change(Some(120.0), Some(100.0)), Some(20.0));
        assert_eq!(percent_change(Some(80.0), Some(100.0)), Some(-20.0));
        assert_eq!(percent_change(Some(100.0), Some(100.0)), Some(0.0));
    }

    #[test]
    fn zero_or_invalid_baseline_has_no_percent_change() {
        assert_eq!(percent_change(Some(100.0), Some(0.0)), None);
        assert_eq!(percent_change(None, Some(100.0)), None);
        assert_eq!(percent_change(Some(100.0), None), None);
        assert_eq!(percent_change(Some(f64::NAN), Some(100.0)), None);
        assert_eq!(percent_change(Some(100.0), Some(f64::INFINITY)), None);
    }
}
