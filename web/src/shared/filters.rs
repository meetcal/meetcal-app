use super::format::WeightClass;
use std::cmp::Ordering;

pub(crate) fn filter_options<'a>(values: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut options = values
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    options.sort();
    options.dedup();
    options
}

pub(crate) fn weight_class_options<'a>(values: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut options = values
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    options.sort_by(|left, right| compare_weight_classes(left, right));
    options.dedup();
    options
}

pub(crate) fn compare_weight_classes(left: &str, right: &str) -> Ordering {
    let left_key = weight_class_key(left);
    let right_key = weight_class_key(right);

    match (left_key.0, right_key.0) {
        (Some(left_weight), Some(right_weight)) => left_weight
            .cmp(&right_weight)
            .then_with(|| left_key.1.cmp(&right_key.1))
            .then_with(|| left.cmp(right)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => left.cmp(right),
    }
}

fn weight_class_key(value: &str) -> (Option<u32>, bool) {
    let digits = value
        .chars()
        .skip_while(|character| !character.is_ascii_digit())
        .take_while(char::is_ascii_digit)
        .collect::<String>();

    (digits.parse().ok(), value.contains('+'))
}

#[derive(Clone, Copy)]
pub(crate) enum SortDirection {
    Ascending,
    Descending,
}

pub(crate) trait SortKey {
    fn order(&self, other: &Self) -> Ordering;

    fn compare(&self, other: &Self, direction: SortDirection) -> Ordering {
        match direction {
            SortDirection::Ascending => self.order(other),
            SortDirection::Descending => self.order(other).reverse(),
        }
    }
}

impl SortKey for f64 {
    fn order(&self, other: &Self) -> Ordering {
        self.total_cmp(other)
    }
}

impl SortKey for Option<f64> {
    fn order(&self, other: &Self) -> Ordering {
        self.unwrap_or_default().order(&other.unwrap_or_default())
    }
}

impl SortKey for String {
    fn order(&self, other: &Self) -> Ordering {
        self.cmp(other)
    }
}

impl SortKey for WeightClass {
    fn order(&self, other: &Self) -> Ordering {
        compare_weight_classes(self.as_str(), other.as_str())
    }
}

pub(crate) trait SortOrder: Copy + PartialEq + Send + Sync + 'static {
    type Row: Send + Sync + 'static;
    const ALL: &'static [Self];
    fn value(self) -> &'static str;
    fn label(self) -> &'static str;
    fn compare(self, left: &Self::Row, right: &Self::Row) -> Ordering;
    fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .iter()
            .copied()
            .find(|order| order.value() == value)
    }
}

macro_rules! sort_orders {
    ($name:ident for $row:ty {
        $($variant:ident => ($value:literal, $label:literal, $direction:ident by $($field:ident).+)),+ $(,)?
    }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        enum $name {
            $($variant),+
        }

        impl $crate::shared::filters::SortOrder for $name {
            type Row = $row;
            const ALL: &'static [Self] = &[$(Self::$variant),+];

            fn value(self) -> &'static str {
                match self {
                    $(Self::$variant => $value),+
                }
            }

            fn label(self) -> &'static str {
                match self {
                    $(Self::$variant => $label),+
                }
            }

            fn compare(self, left: &$row, right: &$row) -> std::cmp::Ordering {
                use $crate::shared::filters::{SortDirection, SortKey};
                match self {
                    $(Self::$variant => {
                        SortKey::compare(&left.$($field).+, &right.$($field).+, SortDirection::$direction)
                    })+
                }
            }
        }
    };
}
pub(crate) use sort_orders;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weight_classes_sort_by_weight_with_open_classes_last() {
        let options = weight_class_options(
            ["110+kg", "32kg", "110kg", "63+kg", "30kg", "63kg", "32kg"].into_iter(),
        );

        assert_eq!(
            options,
            ["30kg", "32kg", "63kg", "63+kg", "110kg", "110+kg"]
        );
    }

    #[derive(Debug)]
    struct Lift {
        name: String,
        total: Option<f64>,
        class: WeightClass,
    }

    sort_orders!(LiftSort for Lift {
        TotalDesc => ("total_desc", "Total: high to low", Descending by total),
        TotalAsc => ("total_asc", "Total: low to high", Ascending by total),
        NameAsc => ("name_asc", "Name: A to Z", Ascending by name),
        ClassAsc => ("class_asc", "Weight Class", Ascending by class),
    });

    fn sorted(order: LiftSort) -> Vec<String> {
        let mut lifts = [
            ("Bravo", Some(200.0), "110+"),
            ("Alpha", None, "65"),
            ("Delta", Some(250.0), "110"),
        ]
        .map(|(name, total, class)| Lift {
            name: name.to_owned(),
            total,
            class: WeightClass::from(class.to_owned()),
        });
        lifts.sort_by(|left, right| order.compare(left, right));
        lifts.map(|lift| lift.name).to_vec()
    }

    #[test]
    fn each_sort_order_compares_its_own_field_in_its_direction() {
        assert_eq!(sorted(LiftSort::TotalDesc), ["Delta", "Bravo", "Alpha"]);
        assert_eq!(sorted(LiftSort::TotalAsc), ["Alpha", "Bravo", "Delta"]);
        assert_eq!(sorted(LiftSort::NameAsc), ["Alpha", "Bravo", "Delta"]);
        assert_eq!(sorted(LiftSort::ClassAsc), ["Alpha", "Delta", "Bravo"]);
    }

    #[test]
    fn every_sort_order_in_the_menu_reads_back_from_the_address() {
        for order in LiftSort::ALL {
            assert_eq!(LiftSort::parse(order.value()), Some(*order));
            assert!(!order.label().is_empty());
        }
        assert_eq!(LiftSort::parse("not_a_sort_order"), None);
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    fn class() -> impl Strategy<Value = String> {
        prop_oneof![
            (1_u32..400, prop::sample::select(vec!["", "+", "kg", "+kg"]))
                .prop_map(|(weight, suffix)| format!("{weight}{suffix}")),
            (1_u32..400).prop_map(|weight| format!("+{weight}kg")),
            ".{0,8}",
        ]
    }

    fn shuffled<T: Clone + std::fmt::Debug>(
        items: impl Strategy<Value = Vec<T>>,
    ) -> impl Strategy<Value = (Vec<T>, Vec<T>)> {
        items.prop_flat_map(|items| (Just(items.clone()), Just(items).prop_shuffle()))
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn filter_options_are_trimmed_sorted_and_unique_in_any_order(
            (values, reordered) in shuffled(prop::collection::vec(".{0,8}", 0..16)),
        ) {
            let options = filter_options(values.iter().map(String::as_str));
            prop_assert!(options.windows(2).all(|pair| pair[0] < pair[1]));
            prop_assert!(options.iter().all(|option| !option.is_empty() && option.trim() == option));
            for value in values.iter().map(|value| value.trim()).filter(|value| !value.is_empty()) {
                prop_assert!(options.iter().any(|option| option == value));
            }
            prop_assert_eq!(filter_options(reordered.iter().map(String::as_str)), options);
        }

        #[test]
        fn weight_class_options_are_ordered_and_unique_in_any_order(
            (values, reordered) in shuffled(prop::collection::vec(class(), 0..16)),
        ) {
            let options = weight_class_options(values.iter().map(String::as_str));
            let strictly_ordered = options
                .windows(2)
                .all(|pair| compare_weight_classes(&pair[0], &pair[1]) == Ordering::Less);
            prop_assert!(strictly_ordered, "{options:?}");
            prop_assert_eq!(weight_class_options(reordered.iter().map(String::as_str)), options);
        }

        #[test]
        fn weight_classes_compare_as_a_total_order(left in class(), middle in class(), right in class()) {
            prop_assert_eq!(compare_weight_classes(&left, &left), Ordering::Equal);
            prop_assert_eq!(
                compare_weight_classes(&left, &middle),
                compare_weight_classes(&middle, &left).reverse()
            );
            prop_assert_eq!(compare_weight_classes(&left, &middle) == Ordering::Equal, left == middle);
            if compare_weight_classes(&left, &middle) != Ordering::Greater
                && compare_weight_classes(&middle, &right) != Ordering::Greater
            {
                prop_assert_ne!(compare_weight_classes(&left, &right), Ordering::Greater);
            }
        }

        #[test]
        fn sorting_gives_the_same_order_of_values_from_any_starting_order(
            (values, reordered) in shuffled(prop::collection::vec(
                prop_oneof![any::<f64>(), -500.0_f64..500.0, Just(0.0), Just(-0.0)],
                0..16,
            )),
            descending in any::<bool>(),
        ) {
            let direction = if descending { SortDirection::Descending } else { SortDirection::Ascending };
            let sorted = |values: &[f64]| {
                let mut values = values.to_vec();
                values.sort_by(|left, right| left.compare(right, direction));
                values.into_iter().map(f64::to_bits).collect::<Vec<_>>()
            };
            let first = sorted(&values);
            prop_assert_eq!(sorted(&reordered), first.clone());
            let ordered = first.windows(2).all(|pair| {
                let ordering = f64::from_bits(pair[0]).total_cmp(&f64::from_bits(pair[1]));
                if descending { ordering != Ordering::Less } else { ordering != Ordering::Greater }
            });
            prop_assert!(ordered);
        }
    }
}
