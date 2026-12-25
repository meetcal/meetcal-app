#![cfg(test)]

use clap::Parser;
use meetcal::parser::Cli;

const REFUSED: [(&str, &[&str]); 17] = [
    (
        "a club comparison covers fixed calendar years",
        &["club-compare", "Club", "--year", "2025"],
    ),
    (
        "a WSO comparison covers fixed calendar years",
        &["wso-compare", "Carolina", "--year", "2025"],
    ),
    (
        "no results are older than 1900",
        &["wso-wrapped", "Carolina", "--year", "1899"],
    ),
    ("a club comparison needs a club", &["club-compare"]),
    ("a WSO comparison needs a WSO", &["wso-compare"]),
    ("an athlete comparison needs an athlete", &["compare"]),
    ("Club Wrapped needs a club", &["club-wrapped"]),
    (
        "club results need a meet",
        &["club-results", "--club", "Columbus Weightlifting"],
    ),
    (
        "club results take flags",
        &["club-results", "Columbus Weightlifting", "Ohio WSO"],
    ),
    (
        "adaptive records take the gender by position",
        &["adaptive-records", "--gender", "Men"],
    ),
    (
        "international rankings take flags",
        &["intl-rankings", "Senior", "Men", "Worlds"],
    ),
    (
        "national rankings take the federation as a flag",
        &["nat-rankings", "Junior Women's 77kg", "USAW"],
    ),
    (
        "qualifying totals take flags",
        &["qualifying-totals", "Senior", "Men", "Nationals"],
    ),
    ("records take flags", &["records", "Senior", "Men", "USAW"]),
    ("standards take flags", &["standards", "Senior", "Men"]),
    (
        "WSO records take flags",
        &["wso-records", "Senior", "Men", "Carolina"],
    ),
    (
        "a meet's session and platform are flags",
        &["meet", "2026 VIRUS Weightlifting Series 1", "1", "red"],
    ),
];

#[test]
fn arguments_a_command_does_not_take_are_refused() {
    for (rule, arguments) in REFUSED {
        assert!(
            Cli::try_parse_from(["meetcal"].iter().chain(arguments)).is_err(),
            "{rule}: {arguments:?} was accepted"
        );
    }
}
