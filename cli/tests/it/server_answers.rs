use crate::support::answers::{text, value};
use crate::support::requests::request_bodies;
use crate::support::run::{meetcal, meetcal_in, scratch};
use crate::support::server::serve;
use serde_json::{Value, json};

fn record(federation: &str, gender: &str, age: &str, class: &str) -> Value {
    json!({
        "weight_class": class, "snatch_record": 100, "cj_record": 120, "total_record": 220,
        "gender": gender, "age_category": age, "record_type": federation,
        "snatch_by": null, "cj_by": null, "total_by": null
    })
}

#[test]
fn regional_records_opt_into_provinces_without_adding_them_to_registrations() {
    let (base_url, requests) = serve(vec![
        text(json!(["Carolina", "Québec"])),
        value(json!(["Carolina"])),
        text(json!(["Senior"])),
        text(json!([{
            "wso":"Québec","age_category":"Senior","gender":"Women","weight_class":"86+",
            "snatch_record":112.5,"cj_record":null,"total_record":null,
            "snatch_by":{"name":"Standard","date":null,"location":null},"cj_by":null,"total_by":null
        }])),
    ]);
    for args in [
        &["wsos", "--format", "json"][..],
        &["wsos", "Québec", "--format", "json"],
        &[
            "wso-records",
            "--wso",
            "Québec",
            "--age",
            "Senior",
            "--gender",
            "Women",
            "--format",
            "json",
        ],
    ] {
        let output = meetcal(&base_url, args);
        assert!(output.status.success(), "{output:?}");
        let printed = String::from_utf8(output.stdout).unwrap();
        if args[0] == "wso-records" {
            assert!(
                printed.contains("112.5") && printed.contains("Standard"),
                "{printed}"
            );
        }
    }
    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 4);
    for (body, path) in bodies.iter().zip([
        "reference:wsoList",
        "reference:registrationWsos",
        "reference:wsoAgeGroups",
        "reference:wsoRecords",
    ]) {
        assert_eq!(body["path"], path);
        if path == "reference:registrationWsos" {
            assert!(body["args"].get("includeFederations").is_none());
        } else {
            assert!(
                body["args"]["includeFederations"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("WCH"))
            );
        }
    }
}

#[test]
fn records_asks_the_server_for_one_table() {
    let (base_url, requests) = serve(vec![text(json!([
        record("USAW", "Women", "Senior", "71"),
        record("USAW", "Women", "Senior", "48"),
    ]))]);

    let output = meetcal(
        &base_url,
        &[
            "records",
            "--age",
            "Senior",
            "--gender",
            "f",
            "--federation",
            "usaw",
            "--format",
            "csv",
        ],
    );

    assert_eq!(output.status.code(), Some(0), "{:?}", output);
    let printed = String::from_utf8(output.stdout).unwrap();
    assert!(
        printed.lines().nth(1).unwrap().starts_with("48kg,"),
        "{printed}"
    );
    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["path"], "reference:records");
    assert_eq!(
        bodies[0]["args"],
        json!({"federation": "usaw", "ageCategory": "Senior", "gender": "Women"})
    );
}

#[test]
fn records_matching_nothing_name_the_values_from_the_categories() {
    let (base_url, requests) = serve(vec![
        text(json!([])),
        text(json!([
            {"record_type": "IWF", "gender": "Men", "age_category": "Senior"},
            {"record_type": "USAW", "gender": "Men", "age_category": "Masters 35"},
            {"record_type": "USAW", "gender": "Men", "age_category": "Senior"},
        ])),
    ]);

    let output = meetcal(
        &base_url,
        &[
            "records",
            "--age",
            "Seniors",
            "--gender",
            "Men",
            "--federation",
            "USAW",
        ],
    );

    assert_eq!(output.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains(
            "No records for --age \"Seniors\" with --federation USAW --gender Men. Try one of: \
             Masters 35, Senior"
        ),
        "{stderr}"
    );
    assert_eq!(
        request_bodies(&requests)[1]["path"],
        "reference:recordCategories"
    );
}

#[test]
fn qualifying_totals_matching_nothing_name_the_values_from_the_categories() {
    let (base_url, requests) = serve(vec![
        text(json!([])),
        text(json!([
            {"event_name": "2027 Nationals", "gender": "Men", "age_category": "Junior"},
            {"event_name": "2027 Finals", "gender": "Men", "age_category": "Junior"},
        ])),
    ]);

    let output = meetcal(
        &base_url,
        &[
            "qualifying-totals",
            "--age",
            "Junior",
            "--gender",
            "m",
            "--event",
            "2027 Worlds",
        ],
    );

    assert_eq!(output.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("Try one of: 2027 Finals, 2027 Nationals"),
        "{stderr}"
    );
    let bodies = request_bodies(&requests);
    assert_eq!(
        bodies[0]["args"],
        json!({"event": "2027 Worlds", "ageCategory": "Junior", "gender": "Men", "includeFederations": ["BWL", "WCH"]})
    );
    assert_eq!(bodies[1]["path"], "reference:qualifyingTotalCategories");
    assert_eq!(
        bodies[1]["args"]["includeFederations"],
        bodies[0]["args"]["includeFederations"]
    );
}

#[test]
fn attendance_asks_the_server_for_the_matching_names() {
    let (base_url, requests) = serve(vec![
        value(json!({"meets": [], "count": 0})),
        value(json!({"meets": ["A", "B"], "count": 120})),
    ]);

    let none = meetcal(&base_url, &["attendance", "ohio", "", "wso", "-x", "open"]);
    let many = meetcal(&base_url, &["attendance", "national"]);

    assert!(
        String::from_utf8_lossy(&none.stderr)
            .contains("No meet names contain \"ohio  wso\". Try fewer or shorter words."),
        "{:?}",
        none
    );
    assert!(
        String::from_utf8_lossy(&many.stderr).contains("120 meets contain \"national\""),
        "{:?}",
        many
    );
    let bodies = request_bodies(&requests);
    assert_eq!(bodies[0]["path"], "meets:namesMatching");
    assert_eq!(
        bodies[0]["args"],
        json!({"words": ["ohio", "wso"], "exclude": ["open"]})
    );
}

#[test]
fn a_start_list_read_again_is_revalidated_with_its_tag() {
    let rows = json!([{
        "adaptive": false, "age": 30, "club": "Test Barbell", "entry_total": 200,
        "gender": "Women", "member_id": "1001", "name": "Ada", "session_number": 1, "session_platform": "Red",
        "weight_class": "64", "wso": "Florida",
        "date": "2026-03-07", "weigh_in_time": "07:00:00", "start_time": "09:00:00"
    }]);
    let (base_url, requests) = serve(vec![
        value(json!({ "etag": "\"e1\"", "json": rows.to_string() })),
        value(json!({ "etag": "\"e1\"" })),
    ]);
    let folder = scratch("start-list-tag");
    let run_cached = || {
        let args = ["meet", "Test Meet", "--no-bests", "--format", "csv"];
        meetcal_in(&folder, &base_url, &args)
            .output()
            .expect("run meetcal")
    };

    let first = run_cached();
    let second = run_cached();

    assert_eq!(first.status.code(), Some(0), "{first:?}");
    assert_eq!(second.status.code(), Some(0), "{second:?}");
    assert_eq!(first.stdout, second.stdout);
    assert!(String::from_utf8_lossy(&first.stdout).contains("Ada"));
    let bodies = request_bodies(&requests);
    assert_eq!(bodies[0]["path"], "meets:athletesSessions");
    assert_eq!(bodies[0]["args"], json!({"meet": "Test Meet"}));
    assert_eq!(
        bodies[1]["args"],
        json!({"meet": "Test Meet", "ifNoneMatch": "\"e1\""})
    );
    std::fs::remove_dir_all(folder).unwrap();
}
