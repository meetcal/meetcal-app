use anyhow::{Error, Result, anyhow, bail};
use chrono::{Datelike, Local, NaiveDate};
use clap::Args;

use crate::utils::stats::Gender;

macro_rules! categories {
    () => {
        "Senior, Junior, U17 (or Youth), U15, U13, U11, or Masters 30 … Masters 95"
    };
}

pub(crate) const CATEGORIES: &str = categories!();
pub(crate) const CATEGORY_HELP: &str = concat!("Age category: ", categories!());

pub(crate) fn parse_date(value: &str) -> Result<String, String> {
    let value = value.trim();
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .or_else(|_| NaiveDate::parse_from_str(value, "%b %d, %Y"))
        .map(|date| date.format("%Y-%m-%d").to_string())
        .map_err(|_| "expected a date as YYYY-MM-DD, like 2026-06-20".to_string())
}

pub(crate) fn parse_name(value: &str) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty() {
        return Err("must not be blank".to_string());
    }
    Ok(name.to_string())
}

pub(crate) fn parse_gender(value: &str) -> Result<Gender, String> {
    Gender::parse(value).ok_or_else(|| "expected Men or Women (or m, f, male, female)".to_string())
}

pub(crate) fn is_gender(row_gender: &str, wanted: Gender) -> bool {
    Gender::parse(row_gender) == Some(wanted)
}

pub(crate) fn gender_as_matched(row_gender: &str) -> &str {
    Gender::parse(row_gender).map_or(row_gender.trim(), |gender| gender.label())
}

pub(crate) const YEARS: std::ops::RangeInclusive<i32> = 1900..=9999;

pub(crate) fn parse_year(value: &str) -> Result<i32, String> {
    value
        .trim()
        .parse::<i32>()
        .ok()
        .filter(|year| YEARS.contains(year))
        .ok_or_else(|| format!("expected a year from {} to {}", YEARS.start(), YEARS.end()))
}

pub(crate) fn plus_years(date: &str, years: i32) -> String {
    let year: i32 = date.get(..4).and_then(|y| y.parse().ok()).unwrap_or(0);
    format!("{:04}{}", year + years, date.get(4..).unwrap_or(""))
}

pub(crate) fn year_range(year: i32) -> (String, String) {
    (format!("{year:04}-01-01"), format!("{year:04}-12-31"))
}

pub(crate) fn current_year() -> i32 {
    Local::now().year()
}

pub(crate) const MAX_YEARS: i32 = 5;

#[derive(Args, Debug)]
pub struct DateRange {
    #[arg(help = "Calendar year (defaults to the current year; ignored with --from)")]
    #[arg(long, short = 'y', value_parser = parse_year)]
    pub year: Option<i32>,

    #[arg(help = "Start of the range, YYYY-MM-DD (with --to)")]
    #[arg(long, requires = "to", value_parser = parse_date)]
    pub from: Option<String>,

    #[arg(
        help = "End of the range, YYYY-MM-DD (with --from); less than five years after --from, except for a club's or WSO's leaderboard"
    )]
    #[arg(long, requires = "from", value_parser = parse_date)]
    pub to: Option<String>,
}

impl DateRange {
    pub(crate) fn dates(&self) -> Result<(String, String)> {
        let (from, to) = match (&self.from, &self.to) {
            (Some(from), Some(to)) => (from.clone(), to.clone()),
            _ => year_range(self.year.unwrap_or_else(current_year)),
        };
        if to < from {
            bail!("--to must not be before --from");
        }
        Ok((from, to))
    }
}

pub(crate) fn spans_too_many_years(from: &str, to: &str) -> bool {
    to >= plus_years(from, MAX_YEARS).as_str()
}

pub(crate) fn unknown_federation<'a>(
    federation: Option<&str>,
    federations: impl IntoIterator<Item = &'a str>,
) -> Option<Error> {
    let wanted = federation?.trim();
    let mut present: Vec<&str> = federations.into_iter().collect();
    if present.iter().any(|f| f.eq_ignore_ascii_case(wanted)) {
        return None;
    }
    present.sort_unstable();
    present.dedup();
    present.retain(|f| !f.trim().is_empty());
    Some(if present.is_empty() {
        anyhow!("No results in that range.")
    } else {
        anyhow!(
            "No results from federation \"{wanted}\" in that range. Its federations: {}",
            present.join(", ")
        )
    })
}

pub(crate) fn category(value: &str) -> Result<String> {
    let compact: String = value
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    let label = match compact.as_str() {
        "senior" | "open" => Some("Senior".to_string()),
        "junior" => Some("Junior".to_string()),
        "u17" | "youth" | "16-17" => Some("U17".to_string()),
        "u15" | "14-15" => Some("U15".to_string()),
        "u13" => Some("U13".to_string()),
        "u11" => Some("U11".to_string()),
        other => other
            .strip_prefix("masters")
            .and_then(|age| age.parse::<u32>().ok())
            .filter(|age| (30..=95).contains(age) && age % 5 == 0)
            .map(|age| format!("Masters {age}")),
    };
    match label {
        Some(label) => Ok(label),
        None => bail!(
            "Unknown age category \"{}\"; use {CATEGORIES}",
            value.trim()
        ),
    }
}

fn same_ignoring_case_and_surrounding_space(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

pub(crate) struct Criterion<'a, T> {
    pub(crate) option: &'static str,
    pub(crate) wanted: &'a str,
    pub(crate) of: fn(&T) -> &str,
}

impl<T> Criterion<'_, T> {
    fn matches(&self, row: &T) -> bool {
        same_ignoring_case_and_surrounding_space((self.of)(row), self.wanted)
    }
}

pub(crate) fn narrow<T>(what: &str, mut rows: Vec<T>, criteria: &[Criterion<T>]) -> Result<Vec<T>> {
    let fits = |row: &T| criteria.iter().all(|criterion| criterion.matches(row));
    if !rows.iter().any(fits) {
        return Err(no_match(what, &rows, criteria));
    }
    rows.retain(fits);
    Ok(rows)
}

pub(crate) fn no_match<T>(what: &str, rows: &[T], criteria: &[Criterion<T>]) -> Error {
    let mut remaining: Vec<&T> = rows.iter().collect();
    let mut given = String::new();
    for criterion in criteria {
        if remaining.iter().any(|row| criterion.matches(row)) {
            remaining.retain(|row| criterion.matches(row));
            given.push_str(&format!(
                " {} {}",
                criterion.option,
                criterion.wanted.trim()
            ));
            continue;
        }
        let mut available: Vec<&str> = remaining
            .iter()
            .map(|row| (criterion.of)(row))
            .filter(|value| !value.trim().is_empty())
            .collect();
        available.sort_by_key(|value| value.to_lowercase());
        available.dedup_by(|a, b| same_ignoring_case_and_surrounding_space(a, b));
        let scope = if given.is_empty() {
            String::new()
        } else {
            format!(" with{given}")
        };
        if available.is_empty() {
            return anyhow!("No {what} found{scope}.");
        }
        return anyhow!(
            "No {what} for {} \"{}\"{scope}. Try one of: {}",
            criterion.option,
            criterion.wanted,
            available.join(", ")
        );
    }
    anyhow!("No {what} match those filters.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_roster_gender_reads_women_or_men_as_on_the_website() {
        assert_eq!(gender_as_matched("Female"), "Women");
        assert_eq!(gender_as_matched("MALE"), "Men");
        assert_eq!(gender_as_matched(" female "), "Women");
        assert_eq!(gender_as_matched("Women"), "Women");
        assert_eq!(gender_as_matched(" Mixed "), "Mixed");
        assert_eq!(gender_as_matched(""), "");
    }

    #[test]
    fn a_gender_is_read_however_it_is_spelled_and_anything_else_is_refused() {
        for wanted in ["Men", "men", " m ", "male"] {
            assert_eq!(parse_gender(wanted), Ok(Gender::Men), "{wanted}");
        }
        for wanted in ["Women", "w", "F", "female"] {
            assert_eq!(parse_gender(wanted), Ok(Gender::Women), "{wanted}");
        }
        assert!(parse_gender("mne").is_err());
        assert!(is_gender("Men", Gender::Men));
        assert!(is_gender("male", Gender::Men));
        assert!(!is_gender("Women", Gender::Men));
        assert!(!is_gender("", Gender::Women));
    }

    #[test]
    fn a_year_is_four_digits_from_1900() {
        assert_eq!(parse_year("2026"), Ok(2026));
        assert_eq!(parse_year(" 1900 "), Ok(1900));
        assert_eq!(parse_year("9999"), Ok(9999));
        for refused in ["1899", "10000", "-5", "26", "twenty"] {
            assert!(parse_year(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn a_range_is_the_dates_given_or_a_whole_year() {
        let dates = |year: Option<i32>, range: Option<(&str, &str)>| {
            DateRange {
                year,
                from: range.map(|(from, _)| from.to_string()),
                to: range.map(|(_, to)| to.to_string()),
            }
            .dates()
        };
        let whole = |year: i32| (format!("{year}-01-01"), format!("{year}-12-31"));
        assert_eq!(dates(None, None).unwrap(), whole(current_year()));
        assert_eq!(dates(Some(2025), None).unwrap(), whole(2025));
        assert_eq!(
            dates(Some(2025), Some(("2024-06-01", "2024-06-30"))).unwrap(),
            ("2024-06-01".into(), "2024-06-30".into())
        );
        assert_eq!(
            dates(None, Some(("2024-06-30", "2024-06-01")))
                .unwrap_err()
                .to_string(),
            "--to must not be before --from"
        );
    }

    #[test]
    fn a_range_ends_before_its_fifth_anniversary() {
        assert!(!spans_too_many_years("2021-01-01", "2025-12-31"));
        assert!(!spans_too_many_years("2020-02-29", "2025-02-28"));
        assert!(spans_too_many_years("2021-01-01", "2026-01-01"));
        assert_eq!(plus_years("2020-02-29", 5), "2025-02-29");
    }

    #[test]
    fn dates_take_iso_or_the_shown_format() {
        assert_eq!(parse_date("2026-09-25"), Ok("2026-09-25".to_string()));
        assert_eq!(parse_date(" Sep 25, 2026 "), Ok("2026-09-25".to_string()));
        assert_eq!(parse_date("Sep 5, 2026"), Ok("2026-09-05".to_string()));
        assert!(parse_date("garbage").is_err());
        assert!(parse_date("2026-13-45").is_err());
        assert!(parse_date("2026-02-30").is_err());
    }

    #[test]
    fn an_unknown_federation_names_the_ones_present() {
        let rows = ["USAW", "USAMW", "USAW"];
        assert!(unknown_federation(None, rows).is_none());
        assert!(unknown_federation(Some("usaw"), rows).is_none());
        assert_eq!(
            unknown_federation(Some("zzz"), rows).unwrap().to_string(),
            "No results from federation \"zzz\" in that range. Its federations: USAMW, USAW"
        );
    }

    #[test]
    fn categories_are_normalized_or_refused() {
        assert_eq!(category("senior").unwrap(), "Senior");
        assert_eq!(category("Open").unwrap(), "Senior");
        assert_eq!(category("Youth").unwrap(), "U17");
        assert_eq!(category("u15").unwrap(), "U15");
        assert_eq!(category("Masters45").unwrap(), "Masters 45");
        assert_eq!(category("masters 35").unwrap(), "Masters 35");
        assert!(category("Masters 37").is_err());
        let error = category("Junk").unwrap_err().to_string();
        assert!(error.starts_with("Unknown age category \"Junk\"; use Senior, Junior"));
    }

    type Row = [&'static str; 3];

    const ROWS: [Row; 4] = [
        ["Senior", "Men", "Nationals"],
        ["Junior", "Men", "Nationals"],
        ["Senior", "Women", "American Open Finals"],
        ["Senior", "Men", "American Open Finals"],
    ];

    fn criteria<'a>(age: &'a str, gender: &'a str, event: &'a str) -> [Criterion<'a, Row>; 3] {
        [
            Criterion {
                option: "--age",
                wanted: age,
                of: |row| row[0],
            },
            Criterion {
                option: "--gender",
                wanted: gender,
                of: |row| row[1],
            },
            Criterion {
                option: "--event",
                wanted: event,
                of: |row| row[2],
            },
        ]
    }

    #[test]
    fn rows_narrow_to_the_ones_every_criterion_fits() {
        let narrowed = narrow(
            "totals",
            ROWS.to_vec(),
            &criteria(" senior", "MEN", "nationals "),
        );
        assert_eq!(narrowed.unwrap(), [ROWS[0]]);
        assert_eq!(narrow("totals", ROWS.to_vec(), &[]).unwrap(), ROWS);
        let error = narrow(
            "totals",
            ROWS.to_vec(),
            &criteria("U99", "Men", "Nationals"),
        );
        assert_eq!(
            error.unwrap_err().to_string(),
            "No totals for --age \"U99\". Try one of: Junior, Senior"
        );
    }

    #[test]
    fn lists_what_the_earlier_filters_leave() {
        let error = no_match("totals", &ROWS, &criteria("senior", "Women", "Nationals"));
        assert_eq!(
            error.to_string(),
            "No totals for --event \"Nationals\" with --age senior --gender Women. Try one of: \
             American Open Finals"
        );
    }

    #[test]
    fn says_when_there_is_nothing_at_all() {
        let error = no_match("totals", &[], &criteria("Senior", "Men", "Nationals"));
        assert_eq!(error.to_string(), "No totals found.");
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::utils::format::us_date;
    use chrono::Datelike;
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    fn date() -> impl Strategy<Value = NaiveDate> {
        (1000_i32..=9999, 1_u32..=12, 1_u32..=31)
            .prop_filter_map("a calendar date", |(year, month, day)| {
                NaiveDate::from_ymd_opt(year, month, day)
            })
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_date_option_reads_either_way_a_date_is_written(date in date(), pad in "[ ]{0,2}") {
            let iso = date.format("%Y-%m-%d").to_string();
            prop_assert_eq!(parse_date(&format!("{pad}{iso}{pad}")), Ok(iso.clone()));
            prop_assert_eq!(parse_date(&us_date(&iso)), Ok(iso));
        }

        #[test]
        fn any_date_option_reads_as_a_date_or_explains_itself(value in ".{0,20}") {
            match parse_date(&value) {
                Ok(iso) => prop_assert!(NaiveDate::parse_from_str(&iso, "%Y-%m-%d").is_ok()),
                Err(message) => prop_assert!(message.contains("YYYY-MM-DD")),
            }
        }

        #[test]
        fn a_year_option_reads_only_the_years_it_names(year in any::<i32>(), pad in "[ ]{0,2}") {
            let read = parse_year(&format!("{pad}{year}{pad}"));
            prop_assert_eq!(read.is_ok(), YEARS.contains(&year));
            if let Ok(read) = read {
                prop_assert_eq!(read, year);
                let (start, end) = year_range(year);
                prop_assert_eq!(parse_date(&start), Ok(start.clone()));
                prop_assert_eq!(parse_date(&end), Ok(end.clone()));
            }
        }

        #[test]
        fn moving_a_date_by_years_and_back_returns_it(date in date(), years in -999_i32..=999) {
            let iso = date.format("%Y-%m-%d").to_string();
            let moved = plus_years(&iso, years);
            if (1000..=9999).contains(&(date.year() + years)) {
                prop_assert_eq!(plus_years(&moved, -years), iso);
            }
        }

        #[test]
        fn plus_years_takes_any_text(text in ".{0,12}", years in -100_i32..=100) {
            let _ = plus_years(&text, years);
        }

        #[test]
        fn an_age_category_reads_to_a_label_that_reads_to_itself(
            category_name in prop::sample::select(vec![
                "senior", "Open", "JUNIOR", "u17", "Youth", "16-17", "U15", "14-15", "u13", "U11",
            ]).prop_map(str::to_string)
                .boxed()
                .prop_union((30_u32..=95).prop_map(|age| format!("Masters {age}")).boxed()),
            spaces in "[ ]{0,3}",
        ) {
            let spaced: String = category_name
                .chars()
                .flat_map(|character| [character].into_iter().chain(spaces.chars()))
                .collect();
            let label = category(&category_name);
            prop_assert_eq!(category(&spaced).ok(), label.as_ref().ok().cloned());
            if let Ok(label) = label {
                prop_assert_eq!(category(&label).ok(), Some(label));
            }
        }

        #[test]
        fn any_category_reads_to_a_label_or_lists_what_is_accepted(value in ".{0,16}") {
            match category(&value) {
                Ok(label) => prop_assert_eq!(category(&label).ok(), Some(label)),
                Err(error) => prop_assert!(error.to_string().contains(CATEGORIES)),
            }
        }
    }
}
