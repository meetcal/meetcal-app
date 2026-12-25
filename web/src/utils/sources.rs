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

fn exported<'a>(source: &'a str, name: &str) -> &'a str {
    source
        .lines()
        .find_map(|line| {
            line.strip_prefix("export const ")?
                .strip_prefix(name)?
                .strip_prefix(" = ")?
                .strip_suffix(';')
        })
        .unwrap_or_else(|| panic!("no value is exported as {name}"))
}

fn exported_names(source: &str) -> impl Iterator<Item = &str> {
    source
        .lines()
        .filter_map(|line| line.strip_prefix("export const ")?.split([' ', ':']).next())
}

pub(crate) fn server_constant(source: &str, name: &str) -> f64 {
    exported(source, name)
        .split(" * ")
        .map(|factor| {
            let number = factor.replace('_', "").parse();
            number.unwrap_or_else(|_| server_constant(source, factor))
        })
        .product()
}

pub(crate) fn assert_server_limits(
    source: &str,
    prefix: &str,
    compared: &[(&str, f64)],
    not_used_here: &[&str],
) {
    for (name, value) in compared {
        assert_eq!(server_constant(source, name), *value, "{name}");
    }
    for name in exported_names(source).filter(|name| name.starts_with(prefix)) {
        assert!(
            compared.iter().any(|(compared, _)| *compared == name) || not_used_here.contains(&name),
            "{name} is a limit of the server's that this test does not compare"
        );
    }
}

#[test]
fn a_server_constant_may_be_a_product_and_name_another() {
    let source = "export const FILES = 10;\nexport const BYTES = 20 * 1_024;\nexport const DAILY = FILES * 5;\n";
    assert_eq!(server_constant(source, "FILES"), 10.0);
    assert_eq!(server_constant(source, "BYTES"), 20_480.0);
    assert_eq!(server_constant(source, "DAILY"), 50.0);
}

#[test]
#[should_panic(expected = "MAX_ROWS is a limit of the server's that this test does not compare")]
fn a_new_server_limit_has_to_be_compared_or_named_as_unused() {
    assert_server_limits(
        "export const MAX_FILES = 10;\nexport const MAX_ROWS = 5;\nexport const MAX_MAILS = 2;\n",
        "MAX_",
        &[("MAX_FILES", 10.0)],
        &["MAX_MAILS"],
    );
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
