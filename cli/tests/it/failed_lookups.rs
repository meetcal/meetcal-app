use std::process::Output;

use crate::support::answers::{failed, pass, text, value};
use crate::support::login::{FAR_FUTURE, saved_login};
use crate::support::run::{meetcal, meetcal_in, scratch};
use crate::support::server::{Reply, serve, serve_with};
use serde_json::{Value, json};

fn run(args: &[&str], replies: Vec<Reply>) -> Output {
    let (base_url, _requests) = serve(replies);
    meetcal(&base_url, args)
}

fn run_logged_in(test: &str, args: &[&str], answers: Vec<Reply>) -> Output {
    let replies = [pass("fixture-pass")].into_iter().chain(answers).collect();
    let (base_url, _requests) = serve(replies);
    with_login(test, args, &base_url)
}

fn with_login(test: &str, args: &[&str], base_url: &str) -> Output {
    let folder = scratch(&format!("failed-lookups-{test}"));
    saved_login(&folder.join("meetcal"), base_url, FAR_FUTURE);
    let output = meetcal_in(&folder, base_url, args)
        .output()
        .expect("run meetcal");
    std::fs::remove_dir_all(&folder).unwrap();
    output
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn wsos_fails_when_the_registration_names_cannot_be_read() {
    let output = run(
        &["wsos", "--format", "json"],
        vec![
            text(json!(["Carolina", "Florida"])),
            failed(503, "this list is being built; try again in a minute"),
        ],
    );
    let stderr = stderr(&output);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(output.stdout.is_empty(), "printed a partial list");
    assert!(stderr.contains("reference:registrationWsos"), "{stderr}");
}

#[test]
fn wso_records_does_not_call_a_wso_unknown_when_its_age_groups_cannot_be_read() {
    let output = run(
        &[
            "wso-records",
            "--age",
            "Seniors",
            "--gender",
            "Men",
            "--wso",
            "Carolina",
        ],
        vec![text(json!([])), failed(503, "try again in a minute")],
    );
    let stderr = stderr(&output);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(stderr.contains("reference:wsoAgeGroups"), "{stderr}");
    assert!(!stderr.contains("No records found for WSO"), "{stderr}");
}

#[test]
fn wso_suggestions_never_come_from_the_record_sheets_names() {
    let (base_url, requests) = serve(vec![
        failed(404, "nobody has entered a meet for that WSO"),
        failed(503, "try again in a minute"),
        text(json!(["Carolina"])),
    ]);
    let output = meetcal(&base_url, &["wso-wrapped", "Carolin"]);
    let stderr = stderr(&output);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(
        stderr.contains("No meet registrations found for WSO \"Carolin\""),
        "{stderr}"
    );
    assert!(!stderr.contains("Did you mean"), "{stderr}");
    assert_eq!(requests.lock().unwrap().len(), 2, "{stderr}");
}

#[test]
fn a_misspelled_meet_is_not_called_unknown_when_the_results_names_cannot_be_read() {
    let meet = "2019 Testify Leprechan Lift-off";
    let (base_url, _requests) = serve_with(|request| {
        let asked = |function: &str| request.contains(&format!("\"{function}\""));
        Some(if asked("accessPass:pass") {
            pass("fixture-pass")
        } else if asked("results:meetSummaries") {
            value(json!([]))
        } else if asked("meets:namesPage") {
            failed(503, "try again in a minute")
        } else {
            text(json!([]))
        })
    });
    let output = with_login("results-names", &["meet-results", meet], &base_url);
    assert_fails_with(&output, &format!("No results found for meet \"{meet}\""));
    let stderr = stderr(&output);
    assert!(stderr.contains("meets:namesPage"), "{stderr}");
    assert!(!stderr.contains("is named like"), "{stderr}");
}

#[test]
fn meet_info_knows_an_unknown_meet_by_its_status() {
    let output = run(
        &["meet-info", "No Such Meet"],
        vec![failed(404, "no meet by that name")],
    );
    let stderr = stderr(&output);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(
        stderr.contains("No meet named \"No Such Meet\""),
        "{stderr}"
    );
}

fn athlete_fixture(request: &str) -> Option<Reply> {
    if request.contains("accessPass:pass") {
        return Some(pass("fixture-pass"));
    }
    let answers: Value =
        serde_json::from_str(include_str!("../../../fixtures/wire/results.athlete.json")).unwrap();
    let name = if request.contains("Jordan Twin") {
        "Jordan Twin"
    } else {
        "Avery Fixture"
    };
    let answer = answers["answers"]
        .as_array()?
        .iter()
        .find(|row| row["args"] == json!({ "name": name }))?;
    Some(value(answer["body"].clone()))
}

#[test]
fn a_shared_name_in_head_to_head_suggests_only_the_flag_for_that_side() {
    for (first, second, flag) in [
        ("Jordan Twin", "Avery Fixture", "--first-lifter"),
        ("Avery Fixture", "Jordan Twin", "--second-lifter"),
    ] {
        let (base_url, _requests) = serve_with(athlete_fixture);
        let output = with_login(flag, &["h2h", first, second], &base_url);
        assert_fails_with(&output, &format!("{flag} 30003"));
        let message = stderr(&output);
        assert!(message.contains(&format!("{flag} 30002")), "{message}");
        assert!(
            !message.contains("--other") && !message.contains("--lifter "),
            "{message}"
        );
    }
}

#[test]
fn head_to_head_rejects_two_different_names_for_the_same_lifter() {
    let (base_url, _requests) = serve_with(athlete_fixture);
    let output = with_login(
        "same-lifter",
        &["h2h", "Avery Fixture", "Avery Alias"],
        &base_url,
    );
    assert_fails_with(&output, "Pick two different athletes");
}

fn no_results() -> Reply {
    let none = json!({ "snatch": null, "cj": null, "total": null });
    value(json!({
        "kind": "results",
        "lifter": { "id": "99999999", "name": "", "label": "99999999" },
        "json": "[]",
        "prs": { "set": { "snatch": [], "cj": [], "total": [] }, "current": none },
    }))
}

fn assert_fails_with(output: &Output, message: &str) {
    let stderr = stderr(output);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(output.stdout.is_empty(), "printed a report about nobody");
    assert!(stderr.contains(message), "{stderr}");
}

#[test]
fn a_picked_lifter_with_no_results_is_named_in_the_failure() {
    let missing = "No results found for lifter 99999999 of athlete \"Avery Fixture\"";
    for command in ["search", "progress", "qualify"] {
        let output = run_logged_in(
            command,
            &[command, "Avery Fixture", "--lifter", "99999999"],
            vec![no_results(), no_results(), no_results()],
        );
        assert_fails_with(&output, missing);
    }

    let output = run_logged_in(
        "h2h",
        &[
            "h2h",
            "Avery Fixture",
            "Blake Fixture",
            "--first-lifter",
            "99999999",
        ],
        vec![no_results(), no_results()],
    );
    assert_fails_with(&output, missing);
}

#[test]
fn a_canadian_lifter_the_server_does_not_know_is_named_too() {
    let output = run_logged_in(
        "canadian",
        &["search", "Avery Fixture", "--lifter", "wch-nobody"],
        vec![failed(404, "Canadian athlete not found")],
    );
    assert_fails_with(
        &output,
        "No results found for lifter wch-nobody of athlete \"Avery Fixture\"",
    );
}

#[test]
fn other_results_that_do_not_exist_are_a_failure() {
    let output = run_logged_in(
        "other",
        &["progress", "Avery Fixture", "--other"],
        vec![no_results()],
    );
    assert_fails_with(
        &output,
        "No results found for athlete \"Avery Fixture\" that no one lifter holds",
    );
}

#[test]
fn a_division_with_no_rankings_says_what_matched_nothing() {
    let division = "Open Men's 65kg";
    let output = run_logged_in(
        "rankings",
        &["nat-rankings", division, "--federation", "usaw"],
        vec![text(json!([]))],
    );
    assert_fails_with(
        &output,
        "No national rankings for \"Open Men's 65kg\" with --federation USAW.",
    );

    let output = run_logged_in(
        "rankings-year",
        &[
            "nat-ranking-year",
            division,
            "--federation",
            "USAW",
            "--year",
            "2019",
        ],
        vec![text(json!([]))],
    );
    assert_fails_with(
        &output,
        "No national rankings for \"Open Men's 65kg\" with --federation USAW --year 2019.",
    );
}
