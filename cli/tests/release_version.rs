#![cfg(test)]

#[test]
fn the_readme_installs_the_version_this_crate_releases() {
    let readme = include_str!("../README.md");
    let tag = format!("--tag cli-v{} meetcal", env!("CARGO_PKG_VERSION"));
    let install_lines: Vec<&str> = readme
        .lines()
        .filter(|line| line.contains("--tag cli-v"))
        .collect();
    assert!(
        !install_lines.is_empty(),
        "cli/README.md has no cargo install --tag line"
    );
    for line in install_lines {
        assert!(
            line.contains(&tag),
            "cli/README.md installs `{line}`, not cli-v{}: run mise run bump-version -- X.Y.Z",
            env!("CARGO_PKG_VERSION")
        );
    }
}
