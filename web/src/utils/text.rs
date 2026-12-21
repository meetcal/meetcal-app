pub fn capitalize_first(text: &str) -> String {
    let mut characters = text.trim().chars();
    match characters.next() {
        Some(first) => first.to_uppercase().chain(characters).collect(),
        None => String::new(),
    }
}

pub fn slug(text: &str) -> String {
    text.to_lowercase()
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_letter_is_capitalized() {
        assert_eq!(capitalize_first("gold"), "Gold");
        assert_eq!(capitalize_first("senior"), "Senior");
        assert_eq!(
            capitalize_first("meet name is required"),
            "Meet name is required"
        );
        assert_eq!(capitalize_first("  file too large "), "File too large");
        assert_eq!(capitalize_first("Already Capital"), "Already Capital");
        assert_eq!(capitalize_first("éclair"), "Éclair");
        assert_eq!(capitalize_first(""), "");
        assert_eq!(capitalize_first("   "), "");
    }

    #[test]
    fn slugs_match_the_app() {
        for case in crate::utils::atlas::shared::cases().slugs {
            assert_eq!(slug(&case.name), case.slug, "{}", case.name);
        }
    }
}
