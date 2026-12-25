#![cfg(test)]
mod support {
    pub(crate) mod failures;
    pub(crate) mod server;
}

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use meetcal::utils::credentials::{self, Credentials};
use serde_json::json;
use support::failures::FUNCTION_FAILED;
use support::server::{OK, Reply, reply, serve};

const FAR_FUTURE: i64 = 4_102_444_800_000;

fn text(rows: serde_json::Value) -> Reply {
    let body = json!({ "status": "success", "value": { "json": rows.to_string() } });
    reply(OK, None, body.to_string())
}

fn failed(status: u16, error: &str) -> Reply {
    let body = json!({
        "status": "error",
        "errorMessage": "Server Error",
        "errorData": { "status": status, "error": error },
    });
    reply(FUNCTION_FAILED, None, body.to_string())
}

fn run(args: &[&str], replies: Vec<Reply>) -> Output {
    let (base_url, _requests) = serve(replies);
    run_against(&base_url, args)
}

fn run_against(base_url: &str, args: &[&str]) -> Output {
    run_in(&config_dir("logged-out"), base_url, args)
}

fn run_logged_in(test: &str, args: &[&str], answers: Vec<Reply>) -> Output {
    let pass = json!({
        "status": "success",
        "value": { "pass": "fixture-pass", "rotatesAt": FAR_FUTURE },
    });
    let replies = [reply(OK, None, pass.to_string())]
        .into_iter()
        .chain(answers)
        .collect();
    let (base_url, _requests) = serve(replies);
    let config = config_dir(test);
    let login = Credentials {
        token: "fixture-token".to_owned(),
        token_id: "fixture-token-id".to_owned(),
        expires_at: FAR_FUTURE,
        deployment: base_url.clone(),
    };
    credentials::save(&config.join("meetcal").join("credentials.json"), &login).unwrap();
    let output = run_in(&config, &base_url, args);
    std::fs::remove_dir_all(&config).unwrap();
    output
}

fn config_dir(test: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "meetcal-failed-lookups-{test}-{}",
        std::process::id()
    ))
}

fn run_in(config: &Path, base_url: &str, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_meetcal"))
        .args(args)
        .env("MEETCAL_CONVEX_URL", base_url)
        .env("XDG_CONFIG_HOME", config)
        .env("XDG_CACHE_HOME", config)
        .env("MEETCAL_NO_UPDATE_CHECK", "1")
        .output()
        .expect("run meetcal")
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
    let no_registrations =
        json!({ "status": "success", "value": { "json": "[]", "cursor": "end", "isDone": true } });
    let (base_url, requests) = serve(vec![
        reply(OK, None, no_registrations.to_string()),
        failed(503, "try again in a minute"),
        text(json!(["Carolina"])),
    ]);
    let output = run_against(&base_url, &["wso-wrapped", "Carolin"]);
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

fn no_results() -> Reply {
    let none = json!({ "snatch": null, "cj": null, "total": null });
    let value = json!({
        "kind": "results",
        "lifter": { "id": "99999999", "name": "", "label": "99999999" },
        "json": "[]",
        "prs": { "set": { "snatch": [], "cj": [], "total": [] }, "current": none },
    });
    reply(
        OK,
        None,
        json!({ "status": "success", "value": value }).to_string(),
    )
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
        vec![failed(404, "Canadian lifter not found")],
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
