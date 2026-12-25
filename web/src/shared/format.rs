use serde::Deserialize;

pub(crate) const NO_VALUE: &str = "—";
pub(crate) const GENDERS: [&str; 2] = ["Men", "Women"];

pub(crate) fn yes_no(value: bool) -> &'static str {
    if value { "Yes" } else { "No" }
}

pub(crate) fn display_weight_class(value: &str) -> String {
    let trimmed = value.trim();
    let number = trimmed
        .strip_suffix("kg")
        .or_else(|| trimmed.strip_suffix("KG"))
        .or_else(|| trimmed.strip_suffix("Kg"))
        .unwrap_or(trimmed)
        .trim();
    let (open, digits) = match (number.strip_prefix('+'), number.strip_suffix('+')) {
        (Some(rest), _) => (true, rest),
        (None, Some(rest)) => (true, rest),
        (None, None) => (false, number),
    };
    let is_class = !digits.is_empty()
        && digits
            .chars()
            .all(|character| character.is_ascii_digit() || character == '.')
        && digits
            .chars()
            .next()
            .is_some_and(|character| character.is_ascii_digit());
    match (is_class, open) {
        (true, true) => format!("{digits}+kg"),
        (true, false) => format!("{digits}kg"),
        (false, _) => trimmed.to_owned(),
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(from = "String")]
pub(crate) struct WeightClass(String);

impl From<String> for WeightClass {
    fn from(class: String) -> Self {
        Self(display_weight_class(&class))
    }
}

impl WeightClass {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for WeightClass {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub(crate) fn display_gender(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("female") {
        "Women".to_owned()
    } else if trimmed.eq_ignore_ascii_case("male") {
        "Men".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn reference_value(value: impl Into<Option<f64>>) -> String {
    match value.into() {
        Some(value) if value.is_finite() && value > 0.0 => value.to_string(),
        _ => NO_VALUE.to_owned(),
    }
}

pub(crate) fn format_us_date(value: &str) -> String {
    const MONTHS: [&str; 12] = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ];
    let parts = value.split('-').collect::<Vec<_>>();
    let parsed = parts
        .as_slice()
        .try_into()
        .ok()
        .and_then(|[year, month, day]: [&str; 3]| {
            Some((
                year.parse::<u32>().ok()?,
                month.parse::<usize>().ok()?,
                day.parse::<u32>().ok()?,
            ))
        });
    parsed
        .and_then(|(year, month, day)| {
            let month_name = MONTHS.get(month.checked_sub(1)?)?;
            (1..=31)
                .contains(&day)
                .then(|| format!("{month_name} {day}, {year}"))
        })
        .unwrap_or_else(|| value.to_owned())
}

pub(crate) fn format_us_time(value: &str) -> String {
    let parts = value.split(':').collect::<Vec<_>>();
    let Some((hour, minute)) = parts
        .first()
        .and_then(|hour| hour.parse::<u32>().ok())
        .zip(parts.get(1).and_then(|minute| minute.parse::<u32>().ok()))
    else {
        return value.to_owned();
    };
    if hour > 23 || minute > 59 {
        return value.to_owned();
    }
    let suffix = if hour < 12 { "AM" } else { "PM" };
    let display_hour = match hour % 12 {
        0 => 12,
        hour => hour,
    };
    format!("{display_hour}:{minute:02} {suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_values_show_none_for_zero_or_missing() {
        assert_eq!(reference_value(Some(184.0)), "184");
        assert_eq!(reference_value(Some(102.5)), "102.5");
        assert_eq!(reference_value(Some(0.0)), "—");
        assert_eq!(reference_value(Some(-1.0)), "—");
        assert_eq!(reference_value(Some(f64::NAN)), "—");
        assert_eq!(reference_value(None), "—");
    }

    #[test]
    fn a_weight_class_reads_as_every_table_writes_it() {
        let read = |class: &str| {
            serde_json::from_value::<WeightClass>(serde_json::json!(class))
                .unwrap()
                .to_string()
        };
        for class in ["+86kg", "86+kg", "86+", "+86"] {
            assert_eq!(read(class), "86+kg", "{class}");
        }
        assert_eq!(read("63"), "63kg");
    }

    #[test]
    fn a_body_weight_the_source_did_not_record_shows_a_dash_not_zero() {
        assert_eq!(reference_value(70.5), "70.5");
        assert_eq!(reference_value(88.0), "88");
        assert_eq!(reference_value(0.0), "—");
        assert_eq!(reference_value(-1.0), "—");
        assert_eq!(reference_value(f64::NAN), "—");
    }

    #[test]
    fn dates_and_times_use_us_display_formats() {
        assert_eq!(format_us_date("2026-06-20"), "June 20, 2026");
        assert_eq!(format_us_date("2026-12-01"), "December 1, 2026");
        for not_a_date in [
            "2026-00-10",
            "2026-13-10",
            "2026-06-00",
            "2026-06-32",
            "2026-06",
            "soon",
        ] {
            assert_eq!(format_us_date(not_a_date), not_a_date);
        }
        assert_eq!(format_us_time("08:00:00"), "8:00 AM");
        assert_eq!(format_us_time("12:30"), "12:30 PM");
    }

    #[test]
    fn a_weight_class_is_trimmed_and_other_text_stays_as_written() {
        for (raw, shown) in [(" 63 ", "63kg"), ("", ""), ("Open", "Open")] {
            assert_eq!(display_weight_class(raw), shown, "{raw:?}");
        }
    }

    #[test]
    fn roster_genders_read_women_and_men() {
        assert_eq!(display_gender("Female"), "Women");
        assert_eq!(display_gender("MALE"), "Men");
        assert_eq!(display_gender("Women"), "Women");
        assert_eq!(display_gender("Men"), "Men");
    }

    #[test]
    fn booleans_display_as_yes_or_no() {
        assert_eq!(yes_no(true), "Yes");
        assert_eq!(yes_no(false), "No");
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_weight_class_shows_the_same_however_often_it_is_shown(
            class in "[+ ]{0,2}[0-9.]{0,4}[+ ]{0,2}(kg|KG|Kg)?[ ]?|.{0,8}",
        ) {
            let shown = display_weight_class(&class);
            prop_assert_eq!(display_weight_class(&shown), shown);
        }

        #[test]
        fn a_class_written_any_way_round_shows_as_the_apps_form(
            whole in 1_u32..400,
            open in any::<bool>(),
            leading in any::<bool>(),
            unit in prop::sample::select(vec!["", "kg", "KG", "Kg", " kg"]),
        ) {
            let written = match (open, leading) {
                (true, true) => format!("+{whole}{unit}"),
                (true, false) => format!("{whole}+{unit}"),
                (false, _) => format!("{whole}{unit}"),
            };
            let plus = if open { "+" } else { "" };
            prop_assert_eq!(display_weight_class(&written), format!("{whole}{plus}kg"));
        }

        #[test]
        fn a_gender_shows_the_same_however_often_it_is_shown(gender in "[ ]{0,2}(female|FEMALE|Male|men|Women)[ ]{0,2}|.{0,8}") {
            let shown = display_gender(&gender);
            prop_assert_eq!(display_gender(&shown), shown);
        }

        #[test]
        fn a_date_shows_its_month_name_day_and_year(
            year in 1000_u32..=9999,
            month in 1_usize..=12,
            day in 1_u32..=31,
        ) {
            let shown = format_us_date(&format!("{year}-{month:02}-{day:02}"));
            let (month_day, shown_year) = shown.split_once(", ").unwrap();
            prop_assert_eq!(shown_year, year.to_string());
            prop_assert!(month_day.ends_with(&format!(" {day}")), "{}", shown);
        }

        #[test]
        fn a_time_shows_on_a_twelve_hour_clock(hour in 0_u32..24, minute in 0_u32..60, seconds in prop::option::of(0_u32..60)) {
            let written = match seconds {
                Some(seconds) => format!("{hour:02}:{minute:02}:{seconds:02}"),
                None => format!("{hour:02}:{minute:02}"),
            };
            let shown = format_us_time(&written);
            let (clock, suffix) = shown.split_once(' ').unwrap();
            let (shown_hour, shown_minute) = clock.split_once(':').unwrap();
            let shown_hour: u32 = shown_hour.parse().unwrap();
            prop_assert!((1..=12).contains(&shown_hour));
            prop_assert_eq!(shown_hour % 12 + if suffix == "PM" { 12 } else { 0 }, hour);
            prop_assert_eq!(shown_minute, format!("{minute:02}"));
        }

        #[test]
        fn text_that_is_not_a_date_or_time_shows_as_written(text in ".{0,20}") {
            let dated = format_us_date(&text);
            prop_assert!(dated == text || dated.contains(", "));
            let timed = format_us_time(&text);
            prop_assert!(timed == text || timed.ends_with(" AM") || timed.ends_with(" PM"));
        }
    }
}
