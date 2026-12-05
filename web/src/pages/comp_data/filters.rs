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

pub(crate) fn matches_filter(value: &str, selected: &str) -> bool {
    selected.is_empty() || value == selected
}

pub(crate) trait SortOrder: Copy + PartialEq + Send + Sync + 'static {
    const ALL: &'static [Self];
    fn value(self) -> &'static str;
    fn label(self) -> &'static str;
    fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .iter()
            .copied()
            .find(|order| order.value() == value)
    }
}

macro_rules! sort_orders {
    ($name:ident { $($variant:ident => ($value:literal, $label:literal)),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        enum $name {
            $($variant),+
        }

        impl $crate::pages::comp_data::filters::SortOrder for $name {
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
        }
    };
}
pub(crate) use sort_orders;

#[cfg(test)]
pub(crate) fn assert_each_sort_order_parses_to_itself<S: SortOrder + std::fmt::Debug>() {
    let mut values = S::ALL.iter().map(|order| order.value()).collect::<Vec<_>>();
    values.sort_unstable();
    values.dedup();
    assert_eq!(values.len(), S::ALL.len(), "two sort orders share a value");
    for order in S::ALL {
        assert_eq!(S::parse(order.value()), Some(*order));
        assert!(!order.label().is_empty());
    }
    assert_eq!(S::parse("not_a_sort_order"), None);
}

#[derive(Clone, Copy)]
pub(crate) enum SortDirection {
    Ascending,
    Descending,
}

pub(crate) fn sort_numeric<T, F>(rows: &mut [&T], value: F, direction: SortDirection)
where
    F: Fn(&T) -> f64,
{
    rows.sort_by(|left, right| {
        let ordering = value(left).total_cmp(&value(right));
        match direction {
            SortDirection::Ascending => ordering,
            SortDirection::Descending => ordering.reverse(),
        }
    });
}

pub(crate) fn sort_text<T, F>(rows: &mut [&T], value: F, direction: SortDirection)
where
    F: Fn(&T) -> &str,
{
    rows.sort_by(|left, right| {
        let ordering = value(left).cmp(value(right));
        match direction {
            SortDirection::Ascending => ordering,
            SortDirection::Descending => ordering.reverse(),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_options_are_trimmed_sorted_unique_and_nonempty() {
        let options = filter_options(["  Women ", "Men", "", "Men", "   ", "Youth"].into_iter());

        assert_eq!(options, ["Men", "Women", "Youth"]);
    }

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

    #[test]
    fn empty_selection_matches_everything() {
        assert!(matches_filter("Senior", ""));
        assert!(matches_filter("Senior", "Senior"));
        assert!(!matches_filter("Junior", "Senior"));
    }

    #[test]
    fn generic_sort_helpers_handle_both_directions() {
        struct Row {
            name: &'static str,
            total: f64,
        }
        let rows = [
            Row {
                name: "Bravo",
                total: 200.0,
            },
            Row {
                name: "Alpha",
                total: 250.0,
            },
        ];
        let mut sorted = rows.iter().collect::<Vec<_>>();

        sort_numeric(&mut sorted, |row| row.total, SortDirection::Descending);
        assert_eq!(sorted[0].total, 250.0);

        sort_text(&mut sorted, |row| row.name, SortDirection::Ascending);
        assert_eq!(sorted[0].name, "Alpha");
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
        fn sorting_rows_gives_the_same_order_of_values_from_any_starting_order(
            (values, reordered) in shuffled(prop::collection::vec(
                prop_oneof![any::<f64>(), -500.0_f64..500.0, Just(0.0), Just(-0.0)],
                0..16,
            )),
            descending in any::<bool>(),
        ) {
            let direction = if descending { SortDirection::Descending } else { SortDirection::Ascending };
            let sorted = |values: &[f64]| {
                let mut rows: Vec<&f64> = values.iter().collect();
                sort_numeric(&mut rows, |value| *value, direction);
                rows.into_iter().map(|value| value.to_bits()).collect::<Vec<_>>()
            };
            let first = sorted(&values);
            prop_assert_eq!(sorted(&reordered), first.clone());
            let ordered = first.windows(2).all(|pair| {
                let ordering = f64::from_bits(pair[0]).total_cmp(&f64::from_bits(pair[1]));
                if descending { ordering != Ordering::Less } else { ordering != Ordering::Greater }
            });
            prop_assert!(ordered);
            let texts: Vec<String> = values.iter().map(f64::to_string).collect();
            let reordered_texts: Vec<String> = reordered.iter().map(f64::to_string).collect();
            let sorted_text = |texts: &[String]| {
                let mut rows: Vec<&String> = texts.iter().collect();
                sort_text(&mut rows, String::as_str, direction);
                rows.into_iter().cloned().collect::<Vec<_>>()
            };
            prop_assert_eq!(sorted_text(&texts), sorted_text(&reordered_texts));
        }
    }
}
