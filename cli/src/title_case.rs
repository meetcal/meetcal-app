use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rule {
    small_words: Vec<String>,
    lowercase_names: Vec<String>,
    labels: Vec<Example>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Example {
    text: String,
    title_case: bool,
}

static RULE: LazyLock<Rule> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../fixtures/title-case.json")).unwrap());

fn without_punctuation(word: &str) -> &str {
    word.trim_matches(|character: char| !character.is_alphanumeric() && character != '%')
}

pub(crate) fn is_title_case(label: &str) -> bool {
    let label = label.trim();
    if label.ends_with(['.', '!', '…']) {
        return true;
    }
    let words = label
        .split(|character: char| character.is_whitespace() || character == '/')
        .map(without_punctuation)
        .flat_map(|word| {
            let is_a_name = RULE.lowercase_names.iter().any(|name| name == word);
            word.split(if is_a_name { ' ' } else { '-' })
        })
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>();
    words.iter().enumerate().all(|(index, word)| {
        let inside = index > 0 && index + 1 < words.len();
        !word.starts_with(char::is_lowercase)
            || RULE.lowercase_names.iter().any(|name| name == word)
            || (inside && RULE.small_words.iter().any(|small| small == word))
    })
}

#[test]
fn title_case_reads_the_shared_examples_as_the_app_does() {
    for example in &RULE.labels {
        assert_eq!(
            is_title_case(&example.text),
            example.title_case,
            "{}",
            example.text
        );
    }
}
