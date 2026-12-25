use std::path::{Path, PathBuf};

use crate::commands::attendance::{ATTENDANCE_BATCH, MAX_MATCHES};
use crate::commands::leaderboard::MAX_LIMIT;
use crate::commands::meet_results::SUMMARY_MEETS_PER_READ;
use crate::commands::qualify::{SENIOR_MEN, SENIOR_WOMEN, U15_MEN, U15_WOMEN, U17_MEN, U17_WOMEN};
use crate::commands::wrapped::WRAPPED_YEARS;
use crate::utils::bests::NAMES_PER_BESTS_READ;
use crate::utils::device_login::MAX_DEVICE_NAME_CHARS;
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::filters::MAX_YEARS;
use meetcal_wire::weight_class::WeightClass;

const INSTALLED_CLIS: &str = "released CLIs keep the value they were built with, so a lower server \
                              limit refuses their requests (400): raise a limit freely, and never \
                              lower one an installed CLI sends";

fn typescript_files(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            typescript_files(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "ts") {
            found.push(path);
        }
    }
}

fn convex_source() -> String {
    let mut files = Vec::new();
    typescript_files(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../convex"),
        &mut files,
    );
    files
        .iter()
        .map(|path| std::fs::read_to_string(path).unwrap())
        .collect()
}

fn server_limit(source: &str, name: &str) -> u64 {
    let declarations: Vec<&str> = source
        .split(&format!("export const {name} = "))
        .skip(1)
        .filter_map(|rest| rest.split_once(';'))
        .map(|(value, _)| value)
        .collect();
    let [value] = declarations.as_slice() else {
        panic!("convex/ declares {name} {} times", declarations.len());
    };
    value
        .replace('_', "")
        .parse()
        .unwrap_or_else(|_| panic!("{name} is {value}, not a number"))
}

fn quoted(list: &str) -> Vec<&str> {
    list.split('\'').skip(1).step_by(2).collect()
}

fn list_after<'a>(source: &'a str, markers: &[&str]) -> Vec<&'a str> {
    let list = markers.iter().fold(source, |rest, marker| {
        rest.split_once(marker)
            .unwrap_or_else(|| panic!("convex/ has no {marker} where the class lists were"))
            .1
    });
    quoted(list.split(']').next().unwrap())
}

#[test]
fn every_limit_the_cli_copies_is_the_servers() {
    let source = convex_source();
    for (ours, value, theirs) in [
        (
            "ATTENDANCE_BATCH",
            ATTENDANCE_BATCH as u64,
            "MAX_ATTENDANCE_MEETS",
        ),
        (
            "SUMMARY_MEETS_PER_READ",
            SUMMARY_MEETS_PER_READ as u64,
            "MAX_SUMMARY_MEETS",
        ),
        (
            "NAMES_PER_BESTS_READ",
            NAMES_PER_BESTS_READ as u64,
            "MAX_NAME_LIST_LEN",
        ),
        ("MAX_LIMIT", u64::from(MAX_LIMIT), "MAX_LEADERBOARD_LIMIT"),
        (
            "MAX_YEARS",
            u64::from(MAX_YEARS.unsigned_abs()),
            "MAX_LEADERBOARD_YEARS",
        ),
        (
            "MAX_DEVICE_NAME_CHARS",
            MAX_DEVICE_NAME_CHARS as u64,
            "MAX_DEVICE_NAME_LENGTH",
        ),
        (
            "first WRAPPED_YEARS",
            WRAPPED_YEARS.start().unsigned_abs(),
            "FIRST_WRAPPED_YEAR",
        ),
        (
            "last WRAPPED_YEARS",
            WRAPPED_YEARS.end().unsigned_abs(),
            "LAST_WRAPPED_YEAR",
        ),
    ] {
        assert_eq!(
            value,
            server_limit(&source, theirs),
            "the CLI's {ours} and Convex's {theirs} differ; {INSTALLED_CLIS}"
        );
    }
}

#[test]
fn the_cli_asks_for_no_more_names_than_the_server_answers() {
    let answered = server_limit(&convex_source(), "MAX_MATCHED_MEETS_ANSWERED");
    assert!(
        MAX_MATCHES as u64 <= answered,
        "attendance reads {MAX_MATCHES} matching meets and Convex answers {answered}; \
         {INSTALLED_CLIS}"
    );
}

#[test]
fn the_classes_qualify_checks_are_the_servers_current_ones() {
    let source = convex_source();
    let seniors = "export const IWF_SENIOR_CLASSES_2026 = ";
    let era = "export const CLASS_ERAS";
    assert!(
        source.contains(
            "CLASS_ERAS: readonly ClassEra[] = [\n  {\n    senior: IWF_SENIOR_CLASSES_2026,"
        ),
        "Convex's current senior classes are no longer IWF_SENIOR_CLASSES_2026"
    );
    for (name, ours, markers) in [
        ("SENIOR_MEN", SENIOR_MEN, [seniors, "Men: ", "["]),
        ("SENIOR_WOMEN", SENIOR_WOMEN, [seniors, "Women: ", "["]),
        ("U17_MEN", U17_MEN, [era, "'16-17': {", "Men: "]),
        (
            "U17_WOMEN",
            U17_WOMEN,
            [era, "'16-17': {\n      Men: ", "Women: "],
        ),
        ("U15_MEN", U15_MEN, [era, "'14-15': {", "Men: "]),
        (
            "U15_WOMEN",
            U15_WOMEN,
            [era, "'14-15': {\n      Men: ", "Women: "],
        ),
    ] {
        let shown: Vec<String> = ours.iter().map(WeightClass::to_string).collect();
        assert_eq!(
            shown,
            list_after(&source, &markers),
            "the CLI's {name} differs from Convex's CLASS_ERAS"
        );
    }
}

#[test]
fn the_federations_hidden_unless_asked_for_are_the_servers() {
    assert_eq!(
        HIDDEN_FEDERATIONS,
        list_after(
            &convex_source(),
            &["export const HIDDEN_FEDERATIONS: readonly string[] = ["]
        )
    );
}
