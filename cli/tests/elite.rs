#![cfg(test)]
use clap::Parser;
use meetcal::parser::Cli;

#[test]
fn rejects_an_unknown_score_and_a_lone_from() {
    assert!(Cli::try_parse_from(["meetcal", "elite", "Carolina", "--youth", "total"]).is_err());
    assert!(Cli::try_parse_from(["meetcal", "elite", "Carolina", "--from", "2025-01-01"]).is_err());
}
