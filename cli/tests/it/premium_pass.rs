use crate::support::answers::{failed, pass, refreshed};
use crate::support::login::{FAR_FUTURE, saved_login};
use crate::support::requests::{authorizations, request_bodies, request_paths};
use crate::support::run::scratch;
use crate::support::server::{OK, reply, serve};
use meetcal::utils::access::{Access, LOGIN_NEEDED};
use meetcal::utils::backend::{PassRefused, actions, premium_action_from, queries, query_from};
use serde_json::{Value, json};

const ROWS: &str = r#"{"status":"success","value":[{"meet":"Test Meet"}]}"#;

async fn read_club(base_url: &str, access: &Access) -> anyhow::Result<Value> {
    query_from(
        base_url,
        access,
        queries::CLUB_MEET_STATS.reading::<Value>(),
        &json!({ "club": "Test Barbell" }),
    )
    .await
}

#[tokio::test]
async fn a_logged_in_read_fetches_the_pass_once_and_carries_it() {
    let (base_url, requests) = serve(vec![
        pass("p1"),
        reply(OK, None, ROWS),
        reply(OK, None, ROWS),
        reply(OK, None, r#"{"status":"success","value":{"json":"[]"}}"#),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "once")),
        &base_url,
        FAR_FUTURE,
    ));

    read_club(&base_url, &access).await.unwrap();
    read_club(&base_url, &access).await.unwrap();
    query_from(
        &base_url,
        &access,
        queries::MEET_SCHEDULE.reading::<Value>(),
        &json!({ "meet": "Test Meet" }),
    )
    .await
    .unwrap();

    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 4);
    assert_eq!(bodies[0]["path"], "accessPass:pass");
    assert_eq!(bodies[0]["args"], json!({}));
    for body in &bodies[1..3] {
        assert_eq!(body["args"], json!({"club": "Test Barbell", "pass": "p1"}));
    }
    assert_eq!(bodies[3]["args"], json!({"meet": "Test Meet"}));
    assert_eq!(
        authorizations(&requests),
        [Some("Bearer jwt-1".to_string()), None, None, None]
    );
    assert!(
        request_paths(&requests)
            .iter()
            .all(|path| path == "/api/query")
    );
}

#[tokio::test]
async fn a_refused_pass_is_renewed_and_the_read_tried_once_more() {
    let (base_url, requests) = serve(vec![
        pass("old"),
        failed(403, "access pass expired"),
        pass("new"),
        reply(OK, None, ROWS),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "renew")),
        &base_url,
        FAR_FUTURE,
    ));

    let rows = read_club(&base_url, &access).await.unwrap();

    assert_eq!(rows, json!([{"meet": "Test Meet"}]));
    let bodies = request_bodies(&requests);
    assert_eq!(
        bodies
            .iter()
            .map(|body| body["args"]["pass"].clone())
            .collect::<Vec<_>>(),
        [Value::Null, json!("old"), Value::Null, json!("new")]
    );
}

#[tokio::test]
async fn a_pass_refused_twice_fails_with_advice() {
    let (base_url, requests) = serve(vec![
        pass("p1"),
        failed(403, "access pass expired"),
        pass("p2"),
        failed(403, "access pass expired"),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "twice")),
        &base_url,
        FAR_FUTURE,
    ));

    let error = read_club(&base_url, &access).await.unwrap_err();

    assert!(PassRefused::is(&error));
    assert!(
        error.to_string().contains("did not accept the access pass"),
        "{error}"
    );
    assert_eq!(requests.lock().unwrap().len(), 4);
}

#[tokio::test]
async fn without_a_login_a_read_goes_without_a_pass() {
    let (base_url, requests) = serve(vec![reply(OK, None, ROWS)]);

    read_club(&base_url, &Access::anonymous()).await.unwrap();

    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["args"], json!({"club": "Test Barbell"}));
}

#[tokio::test]
async fn a_refused_read_without_a_login_says_to_log_in() {
    let (base_url, requests) = serve(vec![failed(401, "access pass required")]);

    let error = read_club(&base_url, &Access::anonymous())
        .await
        .unwrap_err();

    assert_eq!(error.to_string(), LOGIN_NEEDED);
    assert!(PassRefused::is(&error));
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_refused_read_without_a_subscription_says_so() {
    let (base_url, requests) = serve(vec![
        failed(403, "subscription required"),
        refreshed(false),
        failed(401, "access pass required"),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "unsubscribed")),
        &base_url,
        FAR_FUTURE,
    ));

    let error = read_club(&base_url, &access).await.unwrap_err();

    assert!(
        error.to_string().contains("MeetCal subscription is needed"),
        "{error}"
    );
    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 3);
    assert_eq!(bodies[1]["path"], "entitlements:refresh");
    assert_eq!(bodies[2]["args"], json!({"club": "Test Barbell"}));
    assert_eq!(
        request_paths(&requests),
        ["/api/query", "/api/action", "/api/query"]
    );
}

#[tokio::test]
async fn a_subscription_convex_has_not_heard_of_is_refreshed_and_gets_the_pass() {
    let (base_url, requests) = serve(vec![
        failed(403, "subscription required"),
        refreshed(true),
        pass("p1"),
        reply(OK, None, ROWS),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "refreshed")),
        &base_url,
        FAR_FUTURE,
    ));

    read_club(&base_url, &access).await.unwrap();

    let bodies = request_bodies(&requests);
    assert_eq!(
        bodies
            .iter()
            .map(|body| body["path"].clone())
            .collect::<Vec<_>>(),
        [
            json!("accessPass:pass"),
            json!("entitlements:refresh"),
            json!("accessPass:pass"),
            json!("reference:clubMeetStats"),
        ]
    );
    assert_eq!(
        bodies[3]["args"],
        json!({"club": "Test Barbell", "pass": "p1"})
    );
    assert_eq!(
        authorizations(&requests),
        [
            Some("Bearer jwt-1".to_string()),
            Some("Bearer jwt-1".to_string()),
            Some("Bearer jwt-1".to_string()),
            None
        ]
    );
}

#[tokio::test]
async fn an_unfinished_refresh_is_retryable_and_the_next_read_gets_a_confirmed_pass() {
    let (base_url, requests) = serve(vec![
        failed(403, "subscription required"),
        failed(503, "subscription verification pending"),
        failed(401, "access pass required"),
        failed(503, "provider unavailable"),
        pass("confirmed"),
        reply(OK, None, ROWS),
    ]);
    let login = saved_login(&scratch("premium-pending"), &base_url, FAR_FUTURE);
    let error = read_club(&base_url, &Access::from_file(login.clone()))
        .await
        .unwrap_err();
    assert!(
        error
            .to_string()
            .contains("Could not get MeetCal's access pass"),
        "{error}"
    );
    let rows = read_club(&base_url, &Access::from_file(login))
        .await
        .unwrap();
    assert_eq!(rows, json!([{"meet": "Test Meet"}]));
    assert_eq!(request_bodies(&requests)[5]["args"]["pass"], "confirmed");
}

#[tokio::test]
async fn a_failed_refresh_leaves_the_read_without_a_pass() {
    let (base_url, requests) = serve(vec![
        failed(403, "subscription required"),
        failed(429, "try again in a minute"),
        reply(OK, None, ROWS),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "refresh-failed")),
        &base_url,
        FAR_FUTURE,
    ));

    read_club(&base_url, &access).await.unwrap();

    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 3);
    assert_eq!(bodies[2]["args"], json!({"club": "Test Barbell"}));
}

#[tokio::test]
async fn an_expired_or_foreign_login_is_not_sent() {
    for (test, deployment, expires_at) in [
        ("expired", None, 1_000),
        (
            "foreign",
            Some("https://elsewhere.convex.cloud"),
            FAR_FUTURE,
        ),
    ] {
        let (base_url, requests) = serve(vec![reply(OK, None, ROWS)]);
        let deployment = deployment.unwrap_or(&base_url);
        let access = Access::from_file(saved_login(
            &scratch(&format!("premium-{}", test)),
            deployment,
            expires_at,
        ));

        read_club(&base_url, &access).await.unwrap();

        let bodies = request_bodies(&requests);
        assert_eq!(bodies.len(), 1, "{test}");
        assert_eq!(bodies[0]["path"], "reference:clubMeetStats", "{test}");
        assert_eq!(authorizations(&requests), [None], "{test}");
    }
}

#[tokio::test]
async fn only_a_dated_search_fetches_the_pass() {
    let (base_url, requests) = serve(vec![
        reply(OK, None, r#"{"status":"success","value":{"results":[]}}"#),
        pass("p1"),
        reply(OK, None, r#"{"status":"success","value":{"results":[]}}"#),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "search")),
        &base_url,
        FAR_FUTURE,
    ));

    query_from(
        &base_url,
        &access,
        queries::SEARCH.reading::<Value>(),
        &json!({"query": "Smi"}),
    )
    .await
    .unwrap();
    query_from(
        &base_url,
        &access,
        queries::SEARCH.reading::<Value>(),
        &json!({"query": "Smith", "startDate": "2026-01-01", "endDate": "2026-12-31"}),
    )
    .await
    .unwrap();

    let bodies = request_bodies(&requests);
    assert_eq!(bodies[0]["args"], json!({"query": "Smi"}));
    assert_eq!(bodies[1]["path"], "accessPass:pass");
    assert_eq!(bodies[2]["args"]["pass"], "p1");
}

#[tokio::test]
async fn a_premium_action_carries_the_pass_and_renews_it_like_a_query() {
    let (base_url, requests) = serve(vec![
        pass("old"),
        failed(403, "access pass expired"),
        pass("new"),
        reply(
            OK,
            None,
            r#"{"status":"success","value":{"rows":[],"federations":["USAW"]}}"#,
        ),
    ]);
    let access = Access::from_file(saved_login(
        &scratch(&format!("premium-{}", "action")),
        &base_url,
        FAR_FUTURE,
    ));
    let args = json!({"from": "2025-01-01", "to": "2025-12-31", "by": "total", "limit": 25});

    let answer = premium_action_from(
        &base_url,
        &access,
        actions::WSO_ELITE.reading::<Value>(),
        &args,
    )
    .await
    .unwrap();

    assert_eq!(answer["federations"], json!(["USAW"]));
    let bodies = request_bodies(&requests);
    assert_eq!(bodies[1]["path"], "results:wsoElite");
    assert_eq!(bodies[1]["args"]["pass"], "old");
    assert_eq!(bodies[3]["args"]["pass"], "new");
    assert_eq!(bodies[3]["args"]["by"], "total");
    assert_eq!(
        request_paths(&requests),
        ["/api/query", "/api/action", "/api/query", "/api/action"]
    );
    assert_eq!(authorizations(&requests)[1], None);
    assert_eq!(authorizations(&requests)[3], None);
}

#[tokio::test]
async fn a_refused_premium_action_without_a_login_says_to_log_in() {
    let (base_url, requests) = serve(vec![failed(401, "access pass required")]);

    let error = premium_action_from(
        &base_url,
        &Access::anonymous(),
        actions::WSO_ELITE.reading::<Value>(),
        &json!({"from": "2025-01-01", "to": "2025-12-31", "by": "total"}),
    )
    .await
    .unwrap_err();

    assert_eq!(error.to_string(), LOGIN_NEEDED);
    assert!(PassRefused::is(&error));
    assert_eq!(request_paths(&requests), ["/api/action"]);
}

const PORT_NO_TEST_CAN_BE_GIVEN: &str = "http://127.0.0.1:1";

#[tokio::test]
async fn a_dead_link_fails_the_pass_and_the_read_together() {
    let access = Access::from_file(saved_login(
        &scratch("premium-dead-link"),
        PORT_NO_TEST_CAN_BE_GIVEN,
        FAR_FUTURE,
    ));

    let error = read_club(PORT_NO_TEST_CAN_BE_GIVEN, &access)
        .await
        .expect_err("nothing listens there");

    assert_eq!(
        error.to_string(),
        "Could not reach MeetCal. Check your internet connection and try again."
    );
    assert!(
        format!("{error:#}").contains("MeetCal was unreachable earlier in this run"),
        "the read tried the dead link again after the pass fetch: {error:#}"
    );
}
