use std::collections::BTreeSet;
use std::path::Path;

fn declared_targets() -> BTreeSet<String> {
    let manifest = include_str!("../../Cargo.toml");
    manifest
        .split("\n[[test]]\n")
        .skip(1)
        .filter_map(|target| target.lines().find_map(|line| line.strip_prefix("path = ")))
        .map(|path| path.trim_matches('"').to_string())
        .collect()
}

fn test_crates_on_disk() -> BTreeSet<String> {
    let tests = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    std::fs::read_dir(tests)
        .unwrap()
        .map(|entry| entry.unwrap())
        .filter_map(|entry| {
            let name = entry.file_name().into_string().unwrap();
            if entry.path().join("main.rs").is_file() {
                return Some(format!("tests/{name}/main.rs"));
            }
            name.ends_with(".rs").then(|| format!("tests/{name}"))
        })
        .collect()
}

#[test]
fn every_test_crate_is_declared_so_none_is_skipped() {
    assert_eq!(
        test_crates_on_disk(),
        declared_targets(),
        "a new test belongs in a module of tests/it; a crate of its own needs a [[test]] in Cargo.toml"
    );
}
