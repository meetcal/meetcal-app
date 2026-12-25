use clap::Parser;
use clap::error::ErrorKind;
use meetcal::parser::Cli;

const REFUSED: &[(&[&str], ErrorKind)] = &[
    (&["club-compare"], ErrorKind::MissingRequiredArgument),
    (&["club-wrapped"], ErrorKind::MissingRequiredArgument),
    (&["compare"], ErrorKind::MissingRequiredArgument),
    (&["wso-compare"], ErrorKind::MissingRequiredArgument),
    (
        &["club-results", "--club", "Columbus Weightlifting"],
        ErrorKind::MissingRequiredArgument,
    ),
    (
        &["club-compare", "Club", "--year", "2025"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["wso-compare", "Carolina", "--year", "2025"],
        ErrorKind::UnknownArgument,
    ),
    (&["compare", "Name", "2"], ErrorKind::UnknownArgument),
    (
        &["wso-wrapped", "Carolina", "--year", "1899"],
        ErrorKind::ValueValidation,
    ),
    (
        &["adaptive-records", "--gender", "Men"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["club-results", "Columbus Weightlifting", "2026 Ohio WSO"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["intl-rankings", "Senior", "Men", "Worlds"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["nat-rankings", "Junior Women's 77kg", "USAW"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["qualifying-totals", "Senior", "Men", "Nationals"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["records", "Senior", "Men", "USAW"],
        ErrorKind::UnknownArgument,
    ),
    (&["standards", "Senior", "Men"], ErrorKind::UnknownArgument),
    (
        &["wso-records", "Senior", "Men", "Carolina"],
        ErrorKind::UnknownArgument,
    ),
    (
        &["meet", "2026 VIRUS Weightlifting Series 1", "1", "red"],
        ErrorKind::UnknownArgument,
    ),
];

#[test]
fn commands_refuse_missing_names_removed_options_and_positional_filters() {
    for (arguments, expected) in REFUSED {
        let refusal = Cli::try_parse_from(["meetcal"].iter().chain(*arguments))
            .err()
            .unwrap_or_else(|| panic!("{arguments:?} was accepted"));
        assert_eq!(refusal.kind(), *expected, "{arguments:?}: {refusal}");
    }
}
