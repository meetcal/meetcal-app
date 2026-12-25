use meetcal_wire::format::MonthStyle;
pub(crate) use meetcal_wire::format::{NO_VALUE, recorded_or_dash, us_time};

pub(crate) const MONTHS: MonthStyle = MonthStyle::Long;
pub(crate) const GENDERS: [&str; 2] = ["Men", "Women"];

pub(crate) fn percent_or_dash(value: Option<usize>) -> String {
    value.map_or_else(|| NO_VALUE.to_owned(), |value| format!("{value}%"))
}

pub(crate) fn us_date(value: &str) -> String {
    meetcal_wire::format::us_date(value, MONTHS)
}

pub(crate) fn yes_no(value: bool) -> &'static str {
    if value { "Yes" } else { "No" }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_spell_the_month_out() {
        assert_eq!(us_date("2026-06-20"), "June 20, 2026");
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
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_gender_shows_the_same_however_often_it_is_shown(gender in "[ ]{0,2}(female|FEMALE|Male|men|Women)[ ]{0,2}|.{0,8}") {
            let shown = display_gender(&gender);
            prop_assert_eq!(display_gender(&shown), shown);
        }
    }
}
