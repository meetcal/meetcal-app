use unicode_normalization::UnicodeNormalization;

pub(crate) fn fold(value: &str) -> String {
    if value.is_ascii() {
        let mut folded = String::with_capacity(value.len());
        for word in value.split_whitespace() {
            if !folded.is_empty() {
                folded.push(' ');
            }
            folded.extend(word.chars().map(|character| character.to_ascii_lowercase()));
        }
        return folded;
    }
    value
        .nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(crate) fn folded_words(value: &str) -> String {
    fold(value)
        .chars()
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fold_composes_accents_like_the_server() {
        assert_eq!(fold("Jose\u{301}  Garci\u{301}a"), fold("JOSÉ García"));
        assert_eq!(fold(" Jane   Doe "), "jane doe");
        assert_eq!(fold("\tJANE\x0bDoe\r\n"), "jane doe");
        assert_eq!(fold(""), "");
        assert_eq!(fold("ΣΟΦΙΑ  Παπαδοπουλος"), "σοφια παπαδοπουλος");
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
        fn a_folded_name_folds_to_itself_with_single_spaces(name in ".{0,24}") {
            let folded = fold(&name);
            prop_assert_eq!(fold(&folded), folded.clone());
            prop_assert_eq!(folded.trim(), folded.as_str());
            prop_assert!(!folded.contains("  "));
            let words = folded_words(&name);
            prop_assert_eq!(folded_words(&words), words);
        }

        #[test]
        fn names_differing_only_in_case_and_spacing_fold_alike(
            words in prop::collection::vec("[A-Za-zÀ-ÖØ-Þà-öø-þ'-]{1,8}", 1..4),
            spaces in prop::collection::vec("[ \t\n]{1,3}", 0..5),
        ) {
            let plain = words.join(" ");
            let mut spaced = spaces.first().cloned().unwrap_or_default();
            for (index, word) in words.iter().enumerate() {
                spaced.push_str(&word.to_uppercase());
                spaced.push_str(spaces.get(index + 1).map_or(" ", String::as_str));
            }
            prop_assert_eq!(fold(&spaced), fold(&plain));
        }
    }
}
