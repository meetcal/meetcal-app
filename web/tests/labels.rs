#![cfg(test)]

use proc_macro2::{Delimiter, TokenStream, TokenTree};
use std::path::Path;

#[path = "../../cli/src/title_case.rs"]
mod title_case;

const LABEL_ELEMENTS: &[&str] = &[
    "h1", "h2", "h3", "button", "legend", "option", "summary", "th", "dt", "label",
];
const TEXT_THAT_MAY_BE_STYLED_AS_A_LABEL: &[&str] = &["a", "A", "p"];
const LABEL_CLASSES: &[&str] = &["button", "cta", "eyebrow", "interaction-link", "store-link"];
const LABEL_FIELDS: &[&str] = &[
    "label",
    "title",
    "eyebrow",
    "seo_title",
    "looking",
    "question",
];
const LABEL_LISTS_END_IN: &str = "HEADERS";
const FUNCTIONS_THAT_SHOW_A_HEADING: &[&str] = &["consent_ended"];
const SELECTS_WITH_A_FIRST_ITEM: &[&str] = &["FilterSelect", "ChoiceSelect"];
const SOMETHING_SHOWN_AT_RUN_TIME: &str = "X";

fn is_punct(token: Option<&TokenTree>, character: char) -> bool {
    matches!(token, Some(TokenTree::Punct(punct)) if punct.as_char() == character)
}

fn ident(token: Option<&TokenTree>) -> Option<String> {
    match token {
        Some(TokenTree::Ident(ident)) => Some(ident.to_string()),
        _ => None,
    }
}

fn text(token: Option<&TokenTree>) -> Option<String> {
    match token {
        Some(TokenTree::Literal(literal)) => {
            let written = literal.to_string();
            written
                .starts_with('"')
                .then(|| serde_json::from_str(&written).ok())
                .flatten()
        }
        _ => None,
    }
}

fn group(token: Option<&TokenTree>) -> Option<Vec<TokenTree>> {
    match token {
        Some(TokenTree::Group(group)) => Some(group.stream().into_iter().collect()),
        _ => None,
    }
}

fn end_of_tag(tokens: &[TokenTree], from: usize) -> usize {
    (from..tokens.len())
        .find(|&at| {
            is_punct(tokens.get(at), '>')
                && !is_punct(tokens.get(at - 1), '-')
                && !is_punct(tokens.get(at - 1), '=')
        })
        .unwrap_or(tokens.len())
}

fn shown_by_a_block(tokens: &[TokenTree], labels: &mut Vec<String>) {
    for (at, token) in tokens.iter().enumerate() {
        let starts = at == 0
            || is_punct(tokens.get(at - 1), ';')
            || (is_punct(tokens.get(at - 1), '>') && is_punct(tokens.get(at.wrapping_sub(2)), '='));
        let ends = tokens.get(at + 1).is_none()
            || is_punct(tokens.get(at + 1), ',')
            || is_punct(tokens.get(at + 1), '.');
        if starts && ends {
            labels.extend(text(Some(token)));
        }
        if let TokenTree::Group(group) = token
            && group.delimiter() == Delimiter::Brace
        {
            let inner = group.stream().into_iter().collect::<Vec<_>>();
            shown_by_a_block(&inner, labels);
        }
    }
}

fn is_styled_as_a_label(tag: &[TokenTree]) -> bool {
    tag.windows(3).any(|attribute| {
        ident(attribute.first()).as_deref() == Some("class")
            && is_punct(attribute.get(1), '=')
            && text(attribute.get(2))
                .is_some_and(|class| LABEL_CLASSES.iter().any(|label| class.contains(label)))
    })
}

fn element_labels(name: &str, tokens: &[TokenTree], from: usize, labels: &mut Vec<String>) {
    let mut written = String::new();
    let mut at = end_of_tag(tokens, from) + 1;
    while at < tokens.len() {
        if is_punct(tokens.get(at), '<') {
            let closes = is_punct(tokens.get(at + 1), '/')
                && ident(tokens.get(at + 2)).as_deref() == Some(name);
            if closes {
                break;
            }
            at = end_of_tag(tokens, at);
        } else if let Some(words) = text(tokens.get(at)) {
            written.push_str(&words);
        } else if let Some(inner) = group(tokens.get(at)) {
            shown_by_a_block(&inner, labels);
            written.push_str(SOMETHING_SHOWN_AT_RUN_TIME);
        }
        at += 1;
    }
    labels.push(written);
}

fn arguments(tokens: &[TokenTree]) -> impl Iterator<Item = Option<String>> {
    tokens
        .split(|token| is_punct(Some(token), ','))
        .map(|argument| text(argument.first()))
}

fn collect(tokens: TokenStream, labels: &mut Vec<String>) {
    let tokens = tokens.into_iter().collect::<Vec<_>>();
    let mut tag = String::new();
    for at in 0..tokens.len() {
        let name = ident(tokens.get(at)).unwrap_or_default();
        let before = |back: usize| at.checked_sub(back).and_then(|at| tokens.get(at));
        if is_punct(before(1), '<') {
            tag.clone_from(&name);
            let tag = &tokens[at..end_of_tag(&tokens, at)];
            let is_a_label = LABEL_ELEMENTS.contains(&name.as_str())
                || (TEXT_THAT_MAY_BE_STYLED_AS_A_LABEL.contains(&name.as_str())
                    && is_styled_as_a_label(tag));
            if is_a_label {
                element_labels(&name, &tokens, at, labels);
            }
        }
        let is_a_field = LABEL_FIELDS.contains(&name.as_str())
            || (name == "placeholder" && SELECTS_WITH_A_FIRST_ITEM.contains(&tag.as_str()));
        let is_given = is_punct(tokens.get(at + 1), '=') || is_punct(tokens.get(at + 1), ':');
        if is_a_field && is_given && !is_punct(before(1), '-') {
            labels.extend(text(tokens.get(at + 2)));
            if ident(tokens.get(at + 2)).as_deref() == Some("format") {
                let format = group(tokens.get(at + 4)).unwrap_or_default();
                labels.extend(
                    text(format.first())
                        .map(|format| format.replace("{}", SOMETHING_SHOWN_AT_RUN_TIME)),
                );
            }
        }
        if FUNCTIONS_THAT_SHOW_A_HEADING.contains(&name.as_str())
            && let Some(inner) = group(tokens.get(at + 1))
        {
            labels.extend(arguments(&inner).next().flatten());
        }
        if name.ends_with(LABEL_LISTS_END_IN) && ident(before(1)).as_deref() == Some("const") {
            let list = tokens[at..]
                .iter()
                .skip_while(|token| !is_punct(Some(token), '='))
                .find_map(|token| group(Some(token)));
            labels.extend(list.iter().flat_map(|list| arguments(list)).flatten());
        }
        let builds_a_filter = matches!(
            (ident(before(3)).as_deref(), name.as_str()),
            (Some("Filter" | "Self"), "text") | (Some("Narrowing"), "by")
        );
        if builds_a_filter && let Some(inner) = group(tokens.get(at + 1)) {
            labels.extend(arguments(&inner).step_by(2).take(2).flatten());
        }
        if name == "sort_orders"
            && is_punct(tokens.get(at + 1), '!')
            && let Some(orders) = tokens[at..].iter().find_map(|token| group(Some(token)))
        {
            let orders = orders.last().cloned();
            for order in group(orders.as_ref()).unwrap_or_default() {
                if let Some(order) = group(Some(&order)) {
                    labels.extend(arguments(&order).nth(1).flatten());
                }
            }
        }
        if let TokenTree::Group(inner) = &tokens[at] {
            collect(inner.stream(), labels);
        }
    }
}

fn without_test_modules(source: &str) -> &str {
    source
        .split_once("#[cfg(test)]\nmod ")
        .map_or(source, |(code, _)| code)
}

fn labels_in(source: &str) -> Vec<String> {
    let mut labels = Vec::new();
    collect(without_test_modules(source).parse().unwrap(), &mut labels);
    labels
}

fn rust_files(folder: &Path, found: &mut Vec<(String, String)>) {
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            let source = std::fs::read_to_string(&path).unwrap();
            found.push((path.to_string_lossy().into_owned(), source));
        }
    }
}

#[test]
fn every_label_the_site_shows_is_in_title_case() {
    let mut files = Vec::new();
    rust_files(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let labels = files
        .iter()
        .flat_map(|(path, source)| {
            labels_in(source)
                .into_iter()
                .map(move |label| (path, label))
        })
        .collect::<Vec<_>>();
    assert!(labels.len() > 150, "read only {} labels", labels.len());
    let sentence_case = labels
        .iter()
        .filter(|(_, label)| !title_case::is_title_case(label))
        .map(|(path, label)| format!("{path}: {label}"))
        .collect::<Vec<_>>();
    assert!(
        sentence_case.is_empty(),
        "write these labels in Title Case:\n{}",
        sentence_case.join("\n")
    );
}

#[test]
fn a_label_is_read_wherever_the_site_writes_one() {
    for (source, expected) in [
        (
            r#"view! { <button class="a b" on:click=move |_| go()>"Try again"</button> }"#,
            vec!["Try again"],
        ),
        (
            r#"view! { <h2>"Take " <em class="x">"meet day"</em></h2> }"#,
            vec!["Take meet day"],
        ),
        (
            r#"view! { <button>"Remove " {name}</button> }"#,
            vec!["Remove X"],
        ),
        (
            r#"view! { <p class="data-eyebrow">"Submit a meet"</p> }"#,
            vec!["Submit a meet"],
        ),
        (
            r#"view! { <A href="/link" attr:class="access-button">"Enter another code"</A> }"#,
            vec!["Enter another code"],
        ),
        (
            r#"view! { <label class="field"><span>"End date " <small>"(optional)"</small></span><input /></label> }"#,
            vec!["End date (optional)"],
        ),
        (
            r#"view! { <button>{move || if busy.get() { "Saving now" } else { "Save it" }}</button> }"#,
            vec!["Saving now", "Save it", "X"],
        ),
        (
            r#"view! { <DataMetric label="Best snatch" value=x /> }"#,
            vec!["Best snatch"],
        ),
        (
            r#"view! { <ScoreMenu label=format!("{} score", list.label()) /> }"#,
            vec!["X score"],
        ),
        (
            r#"consent_ended("Code expired", ().into_any())"#,
            vec!["Code expired"],
        ),
        (
            r#"view! { <FilterSelect placeholder="All meets" /> }"#,
            vec!["All meets"],
        ),
        (
            r#"Filter::text("Weight class", "class", "All classes", |row| &row.class)"#,
            vec!["Weight class", "All classes"],
        ),
        (
            r#"Narrowing::by("Event", "event", "All events", "event")"#,
            vec!["Event", "All events"],
        ),
        (
            r#"const HEADERS: &[&str; 2] = &["Rank", "Best lift"];"#,
            vec!["Rank", "Best lift"],
        ),
        (
            r#"sort_orders!(Sort for Row { Desc => ("total_desc", "Total: high", Descending by total) });"#,
            vec!["Total: high"],
        ),
    ] {
        assert_eq!(labels_in(source), expected, "{source}");
    }
}

#[test]
fn prose_and_names_no_visitor_sees_as_a_label_are_not_read() {
    for source in [
        r#"view! { <p class="data-help">"Each file must be small"</p> }"#,
        r#"view! { <input aria-label="Chosen files" placeholder="Search an athlete" /> }"#,
        r#"view! { <button class="access-button" aria-label="Copy it">{icon}</button> }"#,
    ] {
        assert!(
            labels_in(source)
                .iter()
                .all(|label| title_case::is_title_case(label)),
            "{source}"
        );
    }
}
