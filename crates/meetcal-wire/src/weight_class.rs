use std::cmp::Ordering;
use std::fmt;

use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WeightClass {
    kilograms: f64,
    open: bool,
}

impl WeightClass {
    pub const fn up_to(kilograms: f64) -> Self {
        Self {
            kilograms,
            open: false,
        }
    }

    pub const fn over(kilograms: f64) -> Self {
        Self {
            kilograms,
            open: true,
        }
    }

    pub fn parse(label: &str) -> Option<Self> {
        let number = without_unit(label.trim()).trim_end();
        let (open, digits) = match (number.strip_prefix('+'), number.strip_suffix('+')) {
            (Some(rest), _) | (None, Some(rest)) => (true, rest.trim()),
            (None, None) => (false, number),
        };
        let is_number = digits.starts_with(|character: char| character.is_ascii_digit())
            && digits.ends_with(|character: char| character.is_ascii_digit())
            && digits
                .chars()
                .all(|character| character.is_ascii_digit() || character == '.');
        let kilograms = digits
            .parse()
            .ok()
            .filter(|kilograms: &f64| is_number && kilograms.is_finite())?;
        Some(Self { kilograms, open })
    }

    pub fn limit(self) -> f64 {
        if self.open {
            f64::INFINITY
        } else {
            self.kilograms
        }
    }

    fn lightest_first(self, other: Self) -> Ordering {
        self.kilograms
            .total_cmp(&other.kilograms)
            .then(self.open.cmp(&other.open))
    }
}

impl fmt::Display for WeightClass {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{}{}",
            self.kilograms,
            if self.open { "+" } else { "" }
        )
    }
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
        (Some(left), Some(right)) => left.lightest_first(right),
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
                (read.kilograms, read.open),
                (class.kilograms, class.open),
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
        fn a_class_reads_back_from_how_it_shows(tenths in 1_u32..4000, open in any::<bool>()) {
            let class = WeightClass { kilograms: f64::from(tenths) / 10.0, open };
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
