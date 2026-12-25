pub const NO_VALUE: &str = "—";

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MonthStyle {
    Long,
    Short,
}

impl MonthStyle {
    fn name(self, month: usize) -> Option<&'static str> {
        let long = *MONTHS.get(month.checked_sub(1)?)?;
        match self {
            Self::Long => Some(long),
            Self::Short => long.get(..3),
        }
    }
}

pub fn us_date(iso: &str, months: MonthStyle) -> String {
    shown_date(iso, months).unwrap_or_else(|| iso.to_owned())
}

fn shown_date(iso: &str, months: MonthStyle) -> Option<String> {
    let mut parts = iso.trim().split('-');
    let year = parts.next()?.parse::<u32>().ok()?;
    let month = months.name(parts.next()?.parse().ok()?)?;
    let day = parts.next()?.parse::<u32>().ok()?;
    ((1..=31).contains(&day) && parts.next().is_none()).then(|| format!("{month} {day}, {year}"))
}

fn clock(time: &str) -> Option<(u32, u32)> {
    let mut parts = time.trim().split(':');
    let hour = parts.next()?.parse().ok()?;
    let minute = parts.next()?.parse().ok()?;
    (hour <= 23 && minute <= 59).then_some((hour, minute))
}

pub fn us_time(time: &str) -> String {
    let Some((hour, minute)) = clock(time) else {
        return time.to_owned();
    };
    let suffix = if hour < 12 { "AM" } else { "PM" };
    let shown_hour = match hour % 12 {
        0 => 12,
        hour => hour,
    };
    format!("{shown_hour}:{minute:02} {suffix}")
}

pub fn time_24h(time: &str) -> String {
    clock(time).map_or_else(
        || time.to_owned(),
        |(hour, minute)| format!("{hour:02}:{minute:02}"),
    )
}

pub fn number(value: f64) -> String {
    let shown = format!("{value:.2}");
    let shown = if shown.contains('.') {
        shown.trim_end_matches('0').trim_end_matches('.')
    } else {
        &shown
    };
    if shown == "-0" { "0" } else { shown }.to_owned()
}

pub fn recorded(value: f64) -> Option<f64> {
    (value.is_finite() && value > 0.0).then_some(value)
}

pub fn recorded_or_dash(value: impl Into<Option<f64>>) -> String {
    value
        .into()
        .and_then(recorded)
        .map_or_else(|| NO_VALUE.to_owned(), number)
}

pub fn capitalized(text: &str) -> String {
    let mut letters = text.trim().chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::fuzz_config;
    use proptest::prelude::*;

    #[test]
    fn a_date_shows_as_a_us_date_with_long_or_short_months() {
        assert_eq!(us_date("2026-06-20", MonthStyle::Long), "June 20, 2026");
        assert_eq!(us_date("2026-06-20", MonthStyle::Short), "Jun 20, 2026");
        assert_eq!(
            us_date(" 2026-12-01 ", MonthStyle::Long),
            "December 1, 2026"
        );
    }

    #[test]
    fn what_is_not_a_date_shows_as_written() {
        for text in [
            "2026-00-10",
            "2026-13-10",
            "2026-06-00",
            "2026-06-32",
            "2026-06",
            "2026-06-20-1",
            "12//5/26",
            "soon",
            "",
        ] {
            assert_eq!(us_date(text, MonthStyle::Long), text);
            assert_eq!(us_date(text, MonthStyle::Short), text);
        }
    }

    #[test]
    fn a_time_shows_on_either_clock_or_as_written() {
        for (time, twelve, twenty_four) in [
            ("08:00:00", "8:00 AM", "08:00"),
            ("12:30", "12:30 PM", "12:30"),
            ("0:05", "12:05 AM", "00:05"),
            (" 23:59 ", "11:59 PM", "23:59"),
            ("24:00", "24:00", "24:00"),
            ("8:60", "8:60", "8:60"),
            ("TBD", "TBD", "TBD"),
        ] {
            assert_eq!(us_time(time), twelve);
            assert_eq!(time_24h(time), twenty_four);
        }
    }

    #[test]
    fn a_number_shows_two_places_without_trailing_zeros() {
        for (value, shown) in [
            (215.0, "215"),
            (100.0, "100"),
            (88.35, "88.35"),
            (88.349_999, "88.35"),
            (102.5, "102.5"),
            (0.0, "0"),
            (-0.001, "0"),
            (-4.5, "-4.5"),
        ] {
            assert_eq!(number(value), shown);
        }
    }

    #[test]
    fn a_body_weight_the_source_did_not_record_shows_a_dash_not_zero() {
        assert_eq!(recorded_or_dash(70.5), "70.5");
        assert_eq!(recorded_or_dash(Some(62.399_999_9)), "62.4");
        assert_eq!(recorded_or_dash(100.0), "100");
        for unrecorded in [
            Some(0.0),
            Some(-1.0),
            Some(f64::NAN),
            Some(f64::INFINITY),
            None,
        ] {
            assert_eq!(recorded_or_dash(unrecorded), NO_VALUE);
        }
    }

    #[test]
    fn capitalizing_raises_the_first_letter_whatever_its_alphabet() {
        for (text, shown) in [
            ("gold", "Gold"),
            ("  file too large ", "File too large"),
            ("Already Capital", "Already Capital"),
            ("élan", "Élan"),
            ("2026", "2026"),
            ("   ", ""),
        ] {
            assert_eq!(capitalized(text), shown);
        }
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_date_shows_its_month_name_day_and_year(
            year in 1000_u32..=9999,
            month in 1_usize..=12,
            day in 1_u32..=31,
        ) {
            let iso = format!("{year}-{month:02}-{day:02}");
            let name = MONTHS[month - 1];
            prop_assert_eq!(us_date(&iso, MonthStyle::Long), format!("{name} {day}, {year}"));
            prop_assert_eq!(us_date(&iso, MonthStyle::Short), format!("{} {day}, {year}", &name[..3]));
        }

        #[test]
        fn a_clock_time_shows_the_same_hour_and_minute_either_way(
            hour in 0_u32..24,
            minute in 0_u32..60,
            seconds in prop::option::of(0_u32..60),
            padded in any::<bool>(),
        ) {
            let hour_written = if padded { format!("{hour:02}") } else { hour.to_string() };
            let seconds = seconds.map_or_else(String::new, |seconds| format!(":{seconds:02}"));
            let written = format!("{hour_written}:{minute:02}{seconds}");
            prop_assert_eq!(time_24h(&written), format!("{hour:02}:{minute:02}"));
            let shown = us_time(&written);
            let (clock, suffix) = shown.split_once(' ').unwrap();
            let (shown_hour, shown_minute) = clock.split_once(':').unwrap();
            let shown_hour: u32 = shown_hour.parse().unwrap();
            prop_assert!((1..=12).contains(&shown_hour));
            prop_assert_eq!(shown_hour % 12 + if suffix == "PM" { 12 } else { 0 }, hour);
            prop_assert_eq!(shown_minute, format!("{minute:02}"));
        }

        #[test]
        fn text_that_is_not_a_date_or_time_shows_as_written(text in ".{0,24}") {
            let dated = us_date(&text, MonthStyle::Long);
            prop_assert!(dated == text || dated.contains(", "));
            let timed = us_time(&text);
            prop_assert!(timed == text || timed.ends_with(" AM") || timed.ends_with(" PM"));
            let clock = time_24h(&text);
            prop_assert!(clock == text || clock.len() == 5);
        }

        #[test]
        fn a_number_reads_back_to_within_half_a_hundredth(value in -1e6_f64..1e6) {
            let shown = number(value);
            prop_assert_ne!(shown.as_str(), "-0");
            prop_assert!(!shown.ends_with('.'));
            prop_assert!(!shown.contains('.') || !shown.ends_with('0'), "{}", shown);
            let read: f64 = shown.parse().unwrap();
            prop_assert!((read - value).abs() <= 0.005 + 1e-9, "{value} shown as {shown}");
        }
    }
}
