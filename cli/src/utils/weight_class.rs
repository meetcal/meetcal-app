use std::cmp::Ordering;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct WeightClass {
    kilograms: f64,
    open: bool,
}

impl WeightClass {
    pub(crate) const fn up_to(kilograms: f64) -> Self {
        Self {
            kilograms,
            open: false,
        }
    }

    pub(crate) const fn over(kilograms: f64) -> Self {
        Self {
            kilograms,
            open: true,
        }
    }

    pub(crate) fn parse(label: &str) -> Option<Self> {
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

    pub(crate) fn limit(self) -> f64 {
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.kilograms, if self.open { "+" } else { "" })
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

fn labels_lightest_first(a: &str, b: &str) -> Ordering {
    match (WeightClass::parse(a), WeightClass::parse(b)) {
        (Some(a), Some(b)) => a.lightest_first(b),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

pub(crate) fn sort_by_class<T, F>(mut items: Vec<T>, class_of: F) -> Vec<T>
where
    F: Fn(&T) -> &str,
{
    items.sort_by(|a, b| labels_lightest_first(class_of(a), class_of(b)));
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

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
        serde_json::from_str(include_str!("../../tests/fixtures/weight_classes.json")).unwrap()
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
        }
        for label in labels().not_classes {
            assert_eq!(WeightClass::parse(&label), None, "{label:?}");
        }
    }

    #[test]
    fn classes_sort_as_the_server_sorts_them() {
        let ordered = labels().lightest_first;
        let backwards: Vec<String> = ordered.iter().rev().cloned().collect();
        assert_eq!(sort_by_class(backwards, |label| label), ordered);
    }

    #[test]
    fn only_a_closed_class_limits_the_bodyweight() {
        assert_eq!(WeightClass::up_to(85.0).limit(), 85.0);
        assert_eq!(WeightClass::over(110.0).limit(), f64::INFINITY);
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    fn class() -> impl Strategy<Value = String> {
        prop_oneof![
            (
                1_u32..400,
                prop::sample::select(vec!["", "+", "kg", "+kg", " KG", "kgkg"])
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
                match labels_lightest_first(pair[0].1, pair[1].1) {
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
        fn any_label_reads_as_a_class_or_nothing(label in ".{0,12}") {
            if let Some(class) = WeightClass::parse(&label) {
                prop_assert_eq!(WeightClass::parse(&class.to_string()), Some(class));
            }
        }
    }
}
