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
    fn slugs_match_the_app() {
        for case in crate::utils::atlas::shared::cases().slugs {
            assert_eq!(slug(&case.name), case.slug, "{}", case.name);
        }
    }
}
