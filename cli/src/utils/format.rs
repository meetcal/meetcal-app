use crate::utils::cell::Cell;
use crate::utils::output::{Rows, column, export_only};
use meetcal_wire::answers::{RecordHolder, RecordLifts};
use meetcal_wire::format::MonthStyle;

pub(crate) use meetcal_wire::format::{NO_VALUE, capitalized, number, time_24h, us_time};

pub(crate) fn us_date(value: &str) -> String {
    meetcal_wire::format::us_date(value, MonthStyle::Short)
}

pub(crate) fn address_parts(parts: &[&str], separator: &str) -> String {
    parts
        .iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(separator)
}

pub(crate) fn date_range(start: &str, end: &str) -> String {
    if start == end || end.is_empty() {
        return us_date(start);
    }
    let (Some((start_year, start_rest)), Some((end_year, end_rest))) =
        (start.split_once('-'), end.split_once('-'))
    else {
        return format!("{} – {}", us_date(start), us_date(end));
    };
    let same_month = start_rest.get(..2) == end_rest.get(..2);
    if start_year == end_year && same_month {
        let end_day = end_rest
            .get(3..)
            .unwrap_or(end_rest)
            .trim_start_matches('0');
        let start_full = us_date(start);
        if let Some((month_day, year)) = start_full.rsplit_once(", ") {
            return format!("{month_day} – {end_day}, {year}");
        }
    }
    format!("{} – {}", us_date(start), us_date(end))
}

pub(crate) fn points(value: Option<f64>) -> String {
    value.map(|value| format!("{value:.2}")).unwrap_or_default()
}

pub(crate) fn percent(value: Option<f64>) -> String {
    value
        .map(|value| format!("{value:.1}%"))
        .unwrap_or_else(|| "N/A".into())
}

pub(crate) fn signed_kg(value: Option<f64>) -> String {
    value
        .map(|value| {
            let rounded = (value * 100.0).round() / 100.0;
            let sign = if rounded > 0.0 { "+" } else { "" };
            format!("{sign}{}kg", number(rounded))
        })
        .unwrap_or_else(|| "N/A".into())
}

fn record_shown(weight: &Cell, holder: Option<&RecordHolder>) -> String {
    let mut lines = vec![weight.shown().to_string()];
    if let Some(holder) = holder {
        lines.push(holder.name.clone());
        lines.extend(holder.detail(MonthStyle::Short));
    }
    lines.join("\n")
}

pub(crate) fn record_rows<'a>(rows: impl IntoIterator<Item = (&'a str, &'a RecordLifts)>) -> Rows {
    let columns = [
        column("class", "Class"),
        column("snatch", "Snatch"),
        export_only("snatch_holder"),
        export_only("snatch_date"),
        export_only("snatch_location"),
        column("cj", "CJ"),
        export_only("cj_holder"),
        export_only("cj_date"),
        export_only("cj_location"),
        column("total", "Total"),
        export_only("total_holder"),
        export_only("total_date"),
        export_only("total_location"),
    ];
    let cells = rows.into_iter().map(|(class, lifts)| {
        let [snatch, snatch_holder, snatch_date, snatch_location] =
            record_cells(lifts.snatch_record, lifts.snatch_by.as_ref());
        let [cj, cj_holder, cj_date, cj_location] =
            record_cells(lifts.cj_record, lifts.cj_by.as_ref());
        let [total, total_holder, total_date, total_location] =
            record_cells(lifts.total_record, lifts.total_by.as_ref());
        [
            Cell::weight_class(class),
            snatch,
            snatch_holder,
            snatch_date,
            snatch_location,
            cj,
            cj_holder,
            cj_date,
            cj_location,
            total,
            total_holder,
            total_date,
            total_location,
        ]
    });
    Rows::new(columns, cells)
}

fn record_cells(value: Option<f64>, holder: Option<&RecordHolder>) -> [Cell; 4] {
    let weight = Cell::if_lifted(value.unwrap_or_default(), "");
    let shown = record_shown(&weight, holder);
    let part = |part: fn(&RecordHolder) -> Option<&str>| {
        Cell::text(holder.and_then(part).unwrap_or_default())
    };
    [
        weight.shown_as(shown),
        part(|holder| Some(&holder.name)),
        part(|holder| holder.date.as_deref()),
        part(|holder| holder.location.as_deref()),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn meet_dates_collapse_within_a_month() {
        assert_eq!(
            date_range("2026-06-30", "2026-07-02"),
            "Jun 30, 2026 – Jul 2, 2026"
        );
    }

    #[test]
    fn record_cells_show_the_holder_when_and_where() {
        let holder = RecordHolder {
            name: "Ada Lift".to_string(),
            date: Some("2025-06-01".to_string()),
            location: Some("Columbus, OH".to_string()),
        };
        let standard = RecordHolder {
            name: "Standard".to_string(),
            date: None,
            location: None,
        };
        let shown = |value, holder| record_cells(value, holder)[0].shown().to_string();
        assert_eq!(
            shown(Some(130.0), Some(&holder)),
            "130\nAda Lift\nJun 1, 2025 · Columbus, OH"
        );
        assert_eq!(shown(Some(90.0), Some(&standard)), "90\nStandard");
        assert_eq!(shown(Some(142.5), None), "142.5");
        assert_eq!(shown(Some(0.0), None), "");
        assert_eq!(shown(None, None), "");
        let exported =
            |value, holder| record_cells(value, holder).map(|cell| cell.exported().clone());
        assert_eq!(
            exported(Some(130.0), Some(&holder)),
            [
                json!(130),
                json!("Ada Lift"),
                json!("2025-06-01"),
                json!("Columbus, OH")
            ]
        );
        assert_eq!(
            exported(Some(0.0), Some(&standard)),
            [Value::Null, json!("Standard"), Value::Null, Value::Null]
        );
    }

    #[test]
    fn changes_and_percentages_show_their_unit() {
        assert_eq!(signed_kg(Some(4.5)), "+4.5kg");
        assert_eq!(percent(None), "N/A");
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::utils::filters::parse_date;
    use chrono::{Datelike, NaiveDate};
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    fn date() -> impl Strategy<Value = NaiveDate> {
        (1000_i32..=9999, 1_u32..=12, 1_u32..=31)
            .prop_filter_map("a calendar date", |(year, month, day)| {
                NaiveDate::from_ymd_opt(year, month, day)
            })
    }

    fn iso(date: NaiveDate) -> String {
        date.format("%Y-%m-%d").to_string()
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_us_date_reads_back_as_the_date_it_shows(date in date()) {
            let shown = us_date(&iso(date));
            prop_assert_eq!(parse_date(&shown), Ok(iso(date)), "{}", shown);
            prop_assert_eq!(date_range(&iso(date), &iso(date)), shown.clone());
            prop_assert_eq!(date_range(&iso(date), ""), shown);
        }

        #[test]
        fn a_range_within_one_month_names_the_month_and_year_once(
            start in date(),
            days in 0_u32..31,
        ) {
            let Some(end) = start.with_day(start.day() + days) else {
                return Ok(());
            };
            let range = date_range(&iso(start), &iso(end));
            if days == 0 {
                prop_assert_eq!(range, us_date(&iso(start)));
            } else {
                let month = start.format("%b");
                prop_assert_eq!(
                    range,
                    format!("{month} {} – {}, {}", start.day(), end.day(), start.year())
                );
            }
        }

        #[test]
        fn signed_kilograms_carry_a_plus_only_above_zero(value in -1e4_f64..1e4) {
            let shown = signed_kg(Some(value));
            let rounded = (value * 100.0).round() / 100.0;
            prop_assert_eq!(shown.starts_with('+'), rounded > 0.0, "{}", shown);
            prop_assert!(shown.ends_with("kg"));
            prop_assert!(!shown.starts_with("-0kg"));
        }
    }
}
