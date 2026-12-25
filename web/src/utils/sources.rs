use std::path::Path;

pub(crate) fn rust_files() -> Vec<(String, String)> {
    fn collect(folder: &Path, found: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                collect(&path, found);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                let source = std::fs::read_to_string(&path).unwrap();
                found.push((path.to_string_lossy().into_owned(), source));
            }
        }
    }
    let mut found = Vec::new();
    collect(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut found,
    );
    found.sort();
    found
}

const TEST_FILES: &[&str] = &["tests.rs", "properties.rs", "wire.rs", "sources.rs"];

pub(crate) fn without_tests<'a>(path: &str, source: &'a str) -> &'a str {
    if TEST_FILES.iter().any(|name| path.ends_with(name)) {
        return "";
    }
    let opens_a_module = |tests: &str| {
        tests.starts_with("mod ") && tests.lines().next().is_some_and(|line| line.ends_with('{'))
    };
    let marker = "#[cfg(test)]\n";
    source
        .match_indices(marker)
        .find(|(start, _)| opens_a_module(&source[start + marker.len()..]))
        .map_or(source, |(start, _)| &source[..start])
}

pub(crate) fn quoted_list<'a>(source: &'a str, name: &str) -> Vec<&'a str> {
    let items = source
        .split_once(&format!("export const {name}"))
        .and_then(|(_, rest)| rest.split_once("= ["))
        .and_then(|(_, rest)| rest.split_once(']'))
        .map(|(items, _)| items)
        .unwrap_or_else(|| panic!("no list is exported as {name}"));
    items.split('\'').skip(1).step_by(2).collect()
}

#[test]
fn no_page_names_a_federation_convex_hides() {
    let hidden = quoted_list(
        include_str!("../../../convex/lib/federations.ts"),
        "HIDDEN_FEDERATIONS",
    );
    assert!(!hidden.is_empty());
    for (path, source) in rust_files() {
        let code = without_tests(&path, &source);
        for federation in &hidden {
            assert!(
                !code.contains(&format!("\"{federation}\"")),
                "{path} names {federation}, which Convex leaves out of its answers"
            );
        }
    }
}
