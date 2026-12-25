use std::cmp::Ordering;
use std::fmt;

use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct WeightClass {
    grams: u32,
    open: bool,
}

impl WeightClass {
    pub const fn up_to(kilograms: f64) -> Self {
        Self {
            grams: (kilograms * 1000.0).round() as u32,
            open: false,
        }
    }

    pub const fn over(kilograms: f64) -> Self {
        Self {
            open: true,
            ..Self::up_to(kilograms)
        }
    }

    pub fn parse(label: &str) -> Option<Self> {
        let number = without_unit(label.trim()).trim_end();
        let (open, digits) = match (number.strip_prefix('+'), number.strip_suffix('+')) {
            (Some(rest), _) | (None, Some(rest)) => (true, rest.trim()),
            (None, None) => (false, number),
        };
        grams(digits).map(|grams| Self { grams, open })
    }

    pub fn limit(self) -> f64 {
        if self.open {
            f64::INFINITY
        } else {
            f64::from(self.grams) / 1000.0
        }
    }
}

impl fmt::Display for WeightClass {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.grams / 1000)?;
        let thousandths = format!("{:03}", self.grams % 1000);
        let decimals = thousandths.trim_end_matches('0');
        if !decimals.is_empty() {
            write!(formatter, ".{decimals}")?;
        }
        formatter.write_str(if self.open { "+" } else { "" })
    }
}

fn grams(kilograms: &str) -> Option<u32> {
    let (whole, decimals) = kilograms.split_once('.').unwrap_or((kilograms, "0"));
    let are_digits =
        |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    if !are_digits(whole) || !are_digits(decimals) || decimals.len() > 3 {
        return None;
    }
    let beyond_the_whole: u32 = decimals
        .bytes()
        .zip([100, 10, 1])
        .map(|(digit, grams)| u32::from(digit - b'0') * grams)
        .sum();
    whole
        .parse::<u32>()
        .ok()?
        .checked_mul(1000)?
        .checked_add(beyond_the_whole)
}

fn without_unit(label: &str) -> &str {
    label
        .len()
        .checked_sub(2)
        .and_then(|at| label.split_at_checked(at))
        .filter(|(_, unit)| unit.eq_ignore_ascii_case("kg"))
        .map_or(label, |(number, _)| number)
}

pub fn display_weight_class(label: &str) -> String {
    WeightClass::parse(label).map_or_else(|| label.trim().to_owned(), |class| format!("{class}kg"))
}

pub fn lightest_first(left: &str, right: &str) -> Ordering {
    match (WeightClass::parse(left), WeightClass::parse(right)) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

pub fn sort_by_class<T>(mut items: Vec<T>, class_of: impl Fn(&T) -> &str) -> Vec<T> {
    items.sort_by(|left, right| lightest_first(class_of(left), class_of(right)));
    items
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(from = "String")]
pub struct ClassLabel(String);

impl From<String> for ClassLabel {
    fn from(label: String) -> Self {
        Self::from(label.as_str())
    }
}

impl From<&str> for ClassLabel {
    fn from(label: &str) -> Self {
        Self(display_weight_class(label))
    }
}

impl std::ops::Deref for ClassLabel {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for ClassLabel {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fuzz_config, project_file};
    use proptest::prelude::*;

    #[derive(Deserialize)]
    struct Labels {
        classes: Vec<Labelled>,
        not_classes: Vec<String>,
        lightest_first: Vec<String>,
    }

    #[derive(Deserialize)]
    struct Labelled {
        label: String,
        kilograms: f64,
        open: bool,
        shown: String,
    }

    fn labels() -> Labels {
        serde_json::from_str(&project_file("fixtures/weight-classes.json")).unwrap()
    }

    #[test]
    fn every_spelling_reads_as_the_class_the_server_reads() {
        for class in labels().classes {
            let read = WeightClass::parse(&class.label).expect(&class.label);
            assert_eq!(
                read,
                WeightClass {
                    open: class.open,
                    ..WeightClass::up_to(class.kilograms)
                },
                "{}",
                class.label
            );
            assert_eq!(read.to_string(), class.shown, "{}", class.label);
            assert_eq!(
                *ClassLabel::from(class.label.as_str()),
                format!("{}kg", class.shown)
            );
        }
        for label in labels().not_classes {
            assert_eq!(WeightClass::parse(&label), None, "{label:?}");
            assert_eq!(display_weight_class(&label), label.trim());
        }
    }

    #[test]
    fn classes_sort_as_the_server_sorts_them() {
        let ordered = labels().lightest_first;
        let backwards: Vec<String> = ordered.iter().rev().cloned().collect();
        assert_eq!(sort_by_class(backwards, |label| label), ordered);
    }

    #[test]
    fn a_half_kilogram_class_sorts_between_its_neighbours_and_an_open_class_after_its_limit() {
        for (lighter, heavier) in [
            ("45kg", "45.5"),
            ("45.5", "46kg"),
            ("87kg", "+87kg"),
            ("+87kg", "87.5kg"),
            ("109+", "Open"),
        ] {
            assert_eq!(lightest_first(lighter, heavier), Ordering::Less);
            assert_eq!(lightest_first(heavier, lighter), Ordering::Greater);
        }
        assert_eq!(lightest_first("+87kg", "87+"), Ordering::Equal);
        assert_eq!(lightest_first("Open", "N/A"), Ordering::Equal);
    }

    #[test]
    fn a_class_is_read_to_the_gram() {
        for (label, shown) in [
            ("58.67", Some("58.67")),
            ("048.500", Some("48.5")),
            ("0.001", Some("0.001")),
            ("48.0005", None),
            ("4294967.296", None),
        ] {
            let read = WeightClass::parse(label).map(|class| class.to_string());
            assert_eq!(read.as_deref(), shown, "{label}");
        }
        assert_eq!(WeightClass::parse("58.67").unwrap().limit(), 58.67);
    }

    #[test]
    fn only_a_closed_class_limits_the_bodyweight() {
        assert_eq!(WeightClass::up_to(85.0).limit(), 85.0);
        assert_eq!(WeightClass::over(110.0).limit(), f64::INFINITY);
    }

    fn class() -> impl Strategy<Value = String> {
        prop_oneof![
            (
                1_u32..400,
                prop::sample::select(vec!["", ".5", "+", "kg", "+kg", " KG", "kgkg"])
            )
                .prop_map(|(weight, suffix)| format!("{weight}{suffix}")),
            (1_u32..400).prop_map(|weight| format!("+{weight}kg")),
            ".{0,8}",
        ]
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn sorting_by_class_orders_every_shuffle_the_same_way_and_keeps_ties_in_order(
            (classes, shuffled) in prop::collection::vec(class(), 0..24)
                .prop_flat_map(|classes| (Just(classes.clone()), Just(classes).prop_shuffle())),
        ) {
            let indexed: Vec<(usize, &str)> = classes.iter().map(String::as_str).enumerate().collect();
            let sorted = sort_by_class(indexed, |(_, class)| class);
            let in_order = sorted.windows(2).all(|pair| {
                match lightest_first(pair[0].1, pair[1].1) {
                    Ordering::Less => true,
                    Ordering::Equal => pair[0].0 < pair[1].0,
                    Ordering::Greater => false,
                }
            });
            prop_assert!(in_order);
            let mut items: Vec<usize> = sorted.iter().map(|(index, _)| *index).collect();
            items.sort_unstable();
            prop_assert_eq!(items, (0..classes.len()).collect::<Vec<_>>());
            let read = |label: &str| WeightClass::parse(label);
            let reshuffled = sort_by_class(shuffled, String::as_str);
            prop_assert_eq!(
                reshuffled.iter().map(|label| read(label)).collect::<Vec<_>>(),
                sorted.iter().map(|(_, label)| read(label)).collect::<Vec<_>>()
            );
        }

        #[test]
        fn a_class_reads_back_from_how_it_shows(grams in 1_u32..400_000, open in any::<bool>()) {
            let class = WeightClass { grams, open };
            prop_assert_eq!(WeightClass::parse(&class.to_string()), Some(class));
            prop_assert_eq!(WeightClass::parse(&format!("{class}kg")), Some(class));
        }

        #[test]
        fn a_class_shows_the_same_however_often_it_is_shown(
            label in "[+ ]{0,2}[0-9.]{0,4}[+ ]{0,2}(kg|KG|Kg)?[ ]?|.{0,12}",
        ) {
            let shown = display_weight_class(&label);
            prop_assert_eq!(WeightClass::parse(&shown), WeightClass::parse(&label));
            prop_assert_eq!(display_weight_class(&shown), shown);
        }
    }
}
