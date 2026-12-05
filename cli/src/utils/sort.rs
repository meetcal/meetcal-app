pub(crate) fn weight_class_key(class: &str) -> (bool, i32, bool) {
    let mut weight = class;
    while let Some(rest) = weight.strip_suffix("kg") {
        weight = rest;
    }
    let is_plus = weight.ends_with('+');
    let weight = weight.trim_end_matches('+');
    let digits = weight.strip_prefix(['+', '-']).unwrap_or(weight);
    if !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && let Ok(number) = weight.parse::<i32>()
    {
        return (false, number, is_plus);
    }
    (true, 0, is_plus)
}

pub(crate) fn sort_by_class<T, F>(mut items: Vec<T>, mut get_weight_class: F) -> Vec<T>
where
    F: FnMut(&T) -> &str,
{
    items.sort_by_key(|item| weight_class_key(get_weight_class(item)));
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classes_sort_by_number_then_plus_then_text() {
        let classes = vec![
            "Open", "110+kg", "45.5", "+87kg", "60kg", "110kg", "48kg ", "48", "87+",
        ];
        assert_eq!(
            sort_by_class(classes, |class| class),
            [
                "48", "60kg", "+87kg", "87+", "110kg", "110+kg", "Open", "45.5", "48kg "
            ]
        );
    }

    #[test]
    fn odd_classes_do_not_panic() {
        assert_eq!(weight_class_key("Open"), (true, 0, false));
        assert_eq!(weight_class_key("45.5"), (true, 0, false));
        assert_eq!(weight_class_key("+87kg"), (false, 87, false));
        assert_eq!(weight_class_key("48KG"), (true, 0, false));
        assert_eq!(weight_class_key(""), (true, 0, false));
        assert_eq!(weight_class_key("+"), (true, 0, true));
        assert_eq!(weight_class_key("99999999999kg"), (true, 0, false));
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
                prop::sample::select(vec!["", "+", "kg", "+kg", "kgkg"])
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
            let sorted = sort_by_class(indexed.clone(), |(_, class)| class);
            let keys: Vec<_> = sorted.iter().map(|(_, class)| weight_class_key(class)).collect();
            prop_assert!(keys.windows(2).all(|pair| pair[0] <= pair[1]));
            let ties_in_order = sorted.windows(2).all(|pair| {
                weight_class_key(pair[0].1) != weight_class_key(pair[1].1) || pair[0].0 < pair[1].0
            });
            prop_assert!(ties_in_order);
            let mut items: Vec<usize> = sorted.iter().map(|(index, _)| *index).collect();
            items.sort_unstable();
            prop_assert_eq!(items, (0..classes.len()).collect::<Vec<_>>());
            let shuffled_keys: Vec<_> = sort_by_class(shuffled, String::as_str)
                .iter()
                .map(|class| weight_class_key(class))
                .collect();
            prop_assert_eq!(shuffled_keys, keys);
        }

        #[test]
        fn a_number_of_kilograms_sorts_by_its_weight_and_plus(
            weight in 0_i32..100_000,
            plus in any::<bool>(),
            units in 0_usize..3,
        ) {
            let class = format!("{weight}{}{}", if plus { "+" } else { "" }, "kg".repeat(units));
            prop_assert_eq!(weight_class_key(&class), (false, weight, plus));
        }
    }
}
