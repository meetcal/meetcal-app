use crate::support::answers::text;
use crate::support::requests::request_bodies;
use crate::support::run::meetcal;
use crate::support::server::serve;
use serde_json::json;

#[test]
fn completed_since_asks_for_that_window_and_names_it_when_nothing_starts_in_it() {
    let (base_url, requests) = serve(vec![text(json!([]))]);
    let output = meetcal(
        &base_url,
        &["meets", "--completed", "--since", "2030-01-01"],
    );

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(0), "stderr: {stderr}");
    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 1, "{bodies:?}");
    assert_eq!(bodies[0]["path"], "meets:completed");
    assert_eq!(bodies[0]["args"], json!({ "since": "2030-01-01" }));
    assert!(
        format!("{stdout}{stderr}").contains("No completed meets starting on or after 2030-01-01."),
        "stdout: {stdout} stderr: {stderr}"
    );
}
