use chrono::{Datelike, Local};
use serde_json::{Value, json};

use crate::support::answers::{failed, text, value};
use crate::support::requests::{request_bodies, request_paths};
use crate::support::run::meetcal;
use crate::support::server::serve;

fn year(label: &str, athletes: usize) -> Value {
    json!({
        "year": label, "athletes": athletes, "meets": 2, "results": 3, "make_rate": 62.5,
        "weight_lifted": 1234.5, "best_snatch": 80, "best_cj": 100, "best_total": 180,
        "average_total": 172.5, "top_meet": "Spring Open", "total_prs": 1, "medals": null,
    })
}

#[test]
fn every_group_report_is_one_finished_answer_from_the_server() {
    let current = Local::now().year();
    let previous = current - 1;
    let current_label = current.to_string();
    for (command, group, expected) in [
        ("club-wrapped", "club", "1234.5kg"),
        ("wso-wrapped", "wso", "1234.5kg"),
        ("club-compare", "club", "Athletes"),
        ("wso-compare", "wso", "Athletes"),
        ("club-trends", "club", "TOP ATHLETES"),
        ("wso-trends", "wso", "TOP ATHLETES"),
    ] {
        let (base_url, requests) = serve(vec![value(json!({
            "years": [year(&previous.to_string(), 1), year(&current_label, 2)],
            "top_lifters": [{
                "name": "Ada", "best_total": 180, "age": "Open Women's 63kg", "date": format!("{current}-03-01"),
                "best_sinclair": 240.5, "best_qpoints": null, "results": 3,
                "first": format!("{previous}-03-01"), "latest": format!("{current}-03-01"),
            }],
        }))]);
        let flags: &[&str] = if command.ends_with("wrapped") {
            &["--year", &current_label]
        } else if command.ends_with("compare") {
            &["--format", "json"]
        } else {
            &[]
        };
        let output = meetcal(&base_url, &[&[command, "Test Group"], flags].concat());
        assert!(output.status.success(), "{command}: {output:?}");
        let printed = String::from_utf8(output.stdout).unwrap();
        assert!(printed.contains(expected), "{command}: {printed}");

        assert_eq!(request_paths(&requests), ["/api/action"], "{command}");
        let bodies = request_bodies(&requests);
        assert_eq!(bodies[0]["path"], "results:groupYears", "{command}");
        let args = &bodies[0]["args"];
        assert_eq!(args[group], "Test Group", "{command}");
        if command.ends_with("compare") {
            assert_eq!(args["from"], format!("{previous}-01-01"));
            assert_eq!(args["to"], format!("{current}-12-31"));
            let rows: Vec<Value> = serde_json::from_str(&printed).unwrap();
            let athletes = rows.iter().find(|row| row["metric"] == "Athletes").unwrap();
            assert_eq!(
                athletes,
                &json!({
                    "metric": "Athletes", "previous_year": previous, "current_year": current,
                    "previous": 1, "current": 2, "difference": 100,
                })
            );
        }
    }
}

#[test]
fn a_group_leaderboard_is_one_ranked_answer_with_no_limit_on_its_range_or_rows() {
    let (base_url, requests) = serve(vec![value(json!({
        "rows": [{
            "name": "Bo", "date": "2016-02-01", "meet": "M1", "age": "Open Men's 89kg",
            "federation": "USAW", "body_weight": 88, "snatch_best": 140, "cj_best": 175,
            "total": 315, "sinclair": 382.5, "qpoints": null, "value": 315,
        }],
        "federations": ["USAW"],
    }))]);
    let output = meetcal(
        &base_url,
        &[
            "leaderboard",
            "--club",
            "Test Group",
            "--from",
            "2010-01-01",
            "--to",
            "2026-12-31",
            "--limit",
            "900",
            "--format",
            "json",
        ],
    );
    assert!(output.status.success(), "{output:?}");
    assert!(String::from_utf8(output.stdout).unwrap().contains("382.5"));
    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["path"], "results:leaderboard");
    assert_eq!(
        bodies[0]["args"],
        json!({ "from": "2010-01-01", "to": "2026-12-31", "by": "total", "limit": 900, "club": "Test Group" })
    );
}

#[test]
fn a_group_nobody_entered_for_is_answered_with_names_like_it_and_other_failures_are_not() {
    let unknown = || failed(404, "No registrations found for club \"Test Barbel\"");
    for args in [
        &["club-wrapped", "Test Barbel"][..],
        &["club-trends", "Test Barbel"],
        &["leaderboard", "--club", "Test Barbel"],
    ] {
        let (base_url, _) = serve(vec![unknown(), text(json!(["Test Barbell", "Other Club"]))]);
        let output = meetcal(&base_url, args);
        let printed = String::from_utf8(output.stderr).unwrap();
        assert!(!output.status.success());
        assert!(
            printed.contains("No meet registrations found for club \"Test Barbel\"")
                && printed.contains("Test Barbell\n"),
            "{printed}"
        );

        let (base_url, requests) = serve(vec![failed(500, "did not finish")]);
        let output = meetcal(&base_url, args);
        let printed = String::from_utf8(output.stderr).unwrap();
        assert!(printed.contains("did not finish"), "{printed}");
        assert_eq!(request_bodies(&requests).len(), 1);
    }
}

#[test]
fn a_year_the_group_has_no_results_in_says_so() {
    let (base_url, _) = serve(vec![value(json!({ "years": [], "top_lifters": null }))]);
    let output = meetcal(&base_url, &["wso-wrapped", "Carolina", "--year", "2019"]);
    let printed = String::from_utf8(output.stderr).unwrap();
    assert!(
        printed.contains("No results found for WSO \"Carolina\" in 2019"),
        "{printed}"
    );
}
