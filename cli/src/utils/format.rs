use comfy_table::Table;

use crate::types::records::RecordHolder;
use crate::utils::weight_class::WeightClass;

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

pub(crate) fn us_date(value: &str) -> String {
    let parts: Vec<&str> = value.trim().split('-').collect();
    if let [year, month, day] = parts.as_slice()
        && let (Ok(year), Ok(month @ 1..=12), Ok(day @ 1..=31)) = (
            year.parse::<u32>(),
            month.parse::<usize>(),
            day.parse::<u32>(),
        )
        && let Some(month_name) = MONTHS.get(month - 1)
    {
        return format!("{month_name} {day}, {year}");
    }
    value.to_string()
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

pub(crate) fn us_time(value: &str) -> String {
    let mut parts = value.trim().split(':');
    let (Some(hour), Some(minute)) = (parts.next(), parts.next()) else {
        return value.to_string();
    };
    let (Ok(hour @ 0..=23), Ok(minute @ 0..=59)) = (hour.parse::<u32>(), minute.parse::<u32>())
    else {
        return value.to_string();
    };
    let suffix = if hour < 12 { "AM" } else { "PM" };
    let hour = match hour % 12 {
        0 => 12,
        hour => hour,
    };
    format!("{hour}:{minute:02} {suffix}")
}

pub(crate) fn time_24h(value: &str) -> String {
    let mut parts = value.trim().split(':');
    let (Some(hour), Some(minute)) = (parts.next(), parts.next()) else {
        return value.to_string();
    };
    let (Ok(hour @ 0..=23), Ok(minute @ 0..=59)) = (hour.parse::<u32>(), minute.parse::<u32>())
    else {
        return value.to_string();
    };
    format!("{hour:02}:{minute:02}")
}

pub(crate) fn kg(value: f64) -> String {
    if value <= 0.0 {
        return String::new();
    }
    value.to_string()
}

pub(crate) const NO_VALUE: &str = "—";

pub(crate) fn points(value: Option<f64>) -> String {
    value.map(|value| format!("{value:.2}")).unwrap_or_default()
}

pub(crate) fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_string();
    }
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.2}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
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

pub(crate) fn display_body_weight(kilograms: f64) -> String {
    if kilograms.is_finite() && kilograms > 0.0 {
        number(kilograms)
    } else {
        NO_VALUE.to_string()
    }
}

pub(crate) fn display_weight_class(value: &str) -> String {
    WeightClass::parse(value).map_or_else(|| value.trim().to_string(), |class| format!("{class}kg"))
}

fn record_weight(value: Option<f64>) -> String {
    value
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| value.to_string())
        .unwrap_or_default()
}

pub(crate) fn record_cell(value: Option<f64>, holder: Option<&RecordHolder>) -> String {
    let mut lines = vec![record_weight(value)];
    if let Some(holder) = holder {
        lines.push(holder.name.clone());
        let detail: Vec<String> = [holder.date.as_deref().map(us_date), holder.location.clone()]
            .into_iter()
            .flatten()
            .filter(|part| !part.trim().is_empty())
            .collect();
        if !detail.is_empty() {
            lines.push(detail.join(" · "));
        }
    }
    lines.join("\n")
}

pub(crate) fn capitalized(word: &str) -> String {
    let mut letters = word.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

pub(crate) struct RecordRow<'a> {
    pub(crate) weight_class: &'a str,
    pub(crate) snatch: (Option<f64>, Option<&'a RecordHolder>),
    pub(crate) cj: (Option<f64>, Option<&'a RecordHolder>),
    pub(crate) total: (Option<f64>, Option<&'a RecordHolder>),
}

pub(crate) fn record_tables<'a>(rows: impl IntoIterator<Item = RecordRow<'a>>) -> (Table, Table) {
    let mut table = Table::new();
    table.set_header(vec!["Class", "Snatch", "CJ", "Total"]);
    let mut data = Table::new();
    data.set_header(record_data_header());
    for record in rows {
        let lifts = [record.snatch, record.cj, record.total];
        let weight_class = display_weight_class(record.weight_class);
        let mut row = vec![weight_class.clone()];
        row.extend(
            lifts
                .iter()
                .map(|(value, holder)| record_cell(*value, *holder)),
        );
        table.add_row(row);
        let mut data_row = vec![weight_class];
        for (value, holder) in lifts {
            data_row.extend(record_data_cells(value, holder));
        }
        data.add_row(data_row);
    }
    (table, data)
}

pub(crate) fn record_data_header() -> Vec<&'static str> {
    let mut header = vec!["Class"];
    for lift in ["Snatch", "CJ", "Total"] {
        header.extend(match lift {
            "Snatch" => ["Snatch", "Snatch Holder", "Snatch Date", "Snatch Location"],
            "CJ" => ["CJ", "CJ Holder", "CJ Date", "CJ Location"],
            _ => ["Total", "Total Holder", "Total Date", "Total Location"],
        });
    }
    header
}

pub(crate) fn record_data_cells(value: Option<f64>, holder: Option<&RecordHolder>) -> [String; 4] {
    [
        record_weight(value),
        holder.map(|holder| holder.name.clone()).unwrap_or_default(),
        holder
            .and_then(|holder| holder.date.clone())
            .unwrap_or_default(),
        holder
            .and_then(|holder| holder.location.clone())
            .unwrap_or_default(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capitalizing_raises_the_first_letter_whatever_its_alphabet() {
        assert_eq!(capitalized("open"), "Open");
        assert_eq!(capitalized("élan"), "Élan");
        assert_eq!(capitalized("Open"), "Open");
        assert_eq!(capitalized("2026"), "2026");
        assert_eq!(capitalized(""), "");
    }

    #[test]
    fn a_body_weight_the_source_did_not_record_shows_a_dash_not_zero() {
        assert_eq!(display_body_weight(70.5), "70.5");
        assert_eq!(display_body_weight(88.0), "88");
        assert_eq!(display_body_weight(0.0), "—");
        assert_eq!(display_body_weight(-1.0), "—");
        assert_eq!(display_body_weight(f64::NAN), "—");
    }

    #[test]
    fn a_weight_class_shows_in_the_form_every_surface_writes_it() {
        assert_eq!(display_weight_class(" 48 "), "48kg");
        assert_eq!(display_weight_class("Open"), "Open");
        assert_eq!(display_weight_class(""), "");
    }

    #[test]
    fn dates_read_as_us_dates() {
        assert_eq!(us_date("2026-13-01"), "2026-13-01");
        assert_eq!(us_date("12//5/26"), "12//5/26");
    }

    #[test]
    fn meet_dates_collapse_within_a_month() {
        assert_eq!(
            date_range("2026-06-30", "2026-07-02"),
            "Jun 30, 2026 – Jul 2, 2026"
        );
    }

    #[test]
    fn times_read_as_twelve_hour() {
        assert_eq!(us_time("08:00"), "8:00 AM");
    }

    #[test]
    fn record_cells_show_the_holder_when_and_where() {
        let holder = RecordHolder {
            name: "Ada Lift".to_string(),
            date: Some("2025-06-01".to_string()),
            location: Some("Columbus, OH".to_string()),
        };
        assert_eq!(
            record_cell(Some(130.0), Some(&holder)),
            "130\nAda Lift\nJun 1, 2025 · Columbus, OH"
        );
        let standard = RecordHolder {
            name: "Standard".to_string(),
            date: None,
            location: None,
        };
        assert_eq!(record_cell(Some(90.0), Some(&standard)), "90\nStandard");
        assert_eq!(record_cell(None, None), "");
        assert_eq!(record_cell(Some(0.0), None), "");
        assert_eq!(record_data_cells(Some(0.0), None)[0], "");
        assert_eq!(record_data_cells(Some(40.0), None)[0], "40");
        assert_eq!(kg(0.0), "");
        assert_eq!(kg(142.5), "142.5");
    }

    #[test]
    fn numbers_format_compactly() {
        assert_eq!(number(215.0), "215");
        assert_eq!(number(88.35), "88.35");
        assert_eq!(signed_kg(Some(4.5)), "+4.5kg");
        assert_eq!(percent(None), "N/A");
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use crate::utils::filters::parse_date;
    use chrono::{Datelike, NaiveDate};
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
                let month = MONTHS[start.month0() as usize];
                prop_assert_eq!(
                    range,
                    format!("{month} {} – {}, {}", start.day(), end.day(), start.year())
                );
            }
        }

        #[test]
        fn a_clock_time_shows_the_same_hour_and_minute_either_way(
            hour in 0_u32..24,
            minute in 0_u32..60,
            seconds in prop::option::of(0_u32..60),
            padded in any::<bool>(),
        ) {
            let written = match (padded, seconds) {
                (true, Some(seconds)) => format!("{hour:02}:{minute:02}:{seconds:02}"),
                (true, None) => format!("{hour:02}:{minute:02}"),
                (false, Some(seconds)) => format!("{hour}:{minute:02}:{seconds:02}"),
                (false, None) => format!("{hour}:{minute:02}"),
            };
            prop_assert_eq!(time_24h(&written), format!("{hour:02}:{minute:02}"));
            let shown = us_time(&written);
            let (clock, suffix) = shown.split_once(' ').unwrap();
            let (shown_hour, shown_minute) = clock.split_once(':').unwrap();
            let shown_hour: u32 = shown_hour.parse().unwrap();
            prop_assert!((1..=12).contains(&shown_hour));
            let back = match suffix {
                "AM" => shown_hour % 12,
                "PM" => shown_hour % 12 + 12,
                other => return Err(TestCaseError::fail(format!("suffix {other}"))),
            };
            prop_assert_eq!(back, hour);
            prop_assert_eq!(shown_minute, format!("{minute:02}"));
        }

        #[test]
        fn text_that_is_not_a_date_or_time_shows_as_written(text in ".{0,24}") {
            let dated = us_date(&text);
            prop_assert!(dated == text || parse_date(&dated).is_ok(), "{}", dated);
            let timed = us_time(&text);
            prop_assert!(timed == text || timed.ends_with(" AM") || timed.ends_with(" PM"));
            let clock = time_24h(&text);
            prop_assert!(clock == text || clock.len() == 5);
            let _ = date_range(&text, &text.chars().rev().collect::<String>());
        }

        #[test]
        fn a_weight_class_shows_the_same_however_often_it_is_shown(class in "[+ ]{0,2}[0-9.]{0,4}[+ ]{0,2}(kg|KG|Kg)?[ ]?|.{0,8}") {
            let shown = display_weight_class(&class);
            prop_assert_eq!(display_weight_class(&shown), shown);
        }

        #[test]
        fn a_whole_or_fractional_class_reads_with_kg_and_its_plus(
            whole in 1_u32..400,
            plus in prop::sample::select(vec!["", "+"]),
            leading in any::<bool>(),
            unit in prop::sample::select(vec!["", "kg", "KG", "Kg"]),
        ) {
            let written = if leading && !plus.is_empty() {
                format!("+{whole}{unit}")
            } else {
                format!("{whole}{plus}{unit}")
            };
            prop_assert_eq!(display_weight_class(&written), format!("{whole}{plus}kg"));
        }

        #[test]
        fn a_number_shows_its_value_to_two_places_without_trailing_zeros(value in -1e6_f64..1e6) {
            let shown = number(value);
            prop_assert_ne!(shown.as_str(), "-0");
            prop_assert!(!shown.ends_with('.'));
            if shown.contains('.') {
                prop_assert!(!shown.ends_with('0'), "{}", shown);
            }
            let read: f64 = shown.parse().unwrap();
            prop_assert!((read - value).abs() <= 0.005 + 1e-9, "{value} shown as {shown}");
            prop_assert_eq!(crate::utils::output::value(&shown).as_f64(), Some(read));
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
