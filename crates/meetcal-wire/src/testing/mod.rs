use std::path::PathBuf;

use crate::envelope::TAG_ARGUMENT;

mod fixture;
mod fuzz;

pub use fixture::{Fixture, fixture};
pub use fuzz::{GATE_RUNS, GATE_SEED, fuzz_config, json_value, powers_of_two, same_numbers};

pub fn project_path(path: &str) -> PathBuf {
    let start = std::env::current_dir().unwrap();
    start
        .ancestors()
        .map(|folder| folder.join(path))
        .find(|found| found.exists())
        .unwrap_or_else(|| panic!("no folder above {} has {path}", start.display()))
}

pub fn project_file(path: &str) -> String {
    let path = project_path(path);
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

pub fn takes_a_tag(function: &str) -> bool {
    let (module, name) = function.split_once(':').unwrap();
    let source = project_file(&format!("convex/{module}.ts"));
    let definition = source
        .split_once(&format!("export const {name} = "))
        .unwrap_or_else(|| panic!("convex/{module}.ts exports no {name}"))
        .1;
    let args = definition
        .split_once("args:")
        .and_then(|(_, args)| args.split_once("handler:"))
        .unwrap_or_else(|| panic!("{function} declares no args before its handler"))
        .0;
    args.contains(TAG_ARGUMENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_functions_own_arguments_say_whether_it_takes_a_tag() {
        assert!(takes_a_tag("results:byMeet"));
        assert!(!takes_a_tag("results:search"));
    }
}
