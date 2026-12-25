#![cfg(test)]

mod support {
    pub(crate) mod bodies;
    pub(crate) mod failures;
    pub(crate) mod retries;
    pub(crate) mod server;
    pub(crate) mod shaped;
}

use meetcal::utils::access::Access;
use meetcal::utils::backend::{
    Endpoint, USER_AGENT, call_function, queries, query_all_pages_from, query_from,
};
use serde_json::{Value, json};
use support::bodies::request_bodies;
use support::failures::FUNCTION_FAILED;
use support::retries::{RATE_LIMITED, UNAVAILABLE};
use support::server::{DROPPED, NOT_FOUND, OK, reply, serve};

async fn fetch(base_url: &str) -> anyhow::Result<Value> {
    query_from(
        base_url,
        &Access::anonymous(),
        queries::CLUB_ATHLETES,
        &json!({ "club": "Test Barbell" }),
    )
    .await
}

#[tokio::test]
async fn succeeds_after_a_429() {
    let (base_url, requests) = serve(vec![
        reply(RATE_LIMITED, Some("1"), r#"{"error":"rate limited"}"#),
        reply(
            OK,
            None,
            r#"{"status":"success","value":[{"meet":"Test Meet"}],"logLines":[]}"#,
        ),
    ]);

    let body = fetch(&base_url).await.expect("request should succeed");

    assert_eq!(body, json!([{ "meet": "Test Meet" }]));
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    for request in requests.iter() {
        assert!(request.starts_with("POST /api/query HTTP/1.1"));
        assert!(request.to_ascii_lowercase().contains(&format!(
            "user-agent: {}\r\n",
            USER_AGENT.to_ascii_lowercase()
        )));
        let body: Value = serde_json::from_str(&request[request.find("\r\n\r\n").unwrap() + 4..])
            .expect("the request body is JSON");
        assert_eq!(
            body,
            json!({"path": "reference:clubAthletes", "args": {"club": "Test Barbell"}, "format": "json"})
        );
    }
}

#[tokio::test]
async fn backs_off_on_503_without_retry_after() {
    let (base_url, requests) = serve(vec![
        reply(UNAVAILABLE, None, ""),
        reply(OK, None, r#"{"status":"success","value":[]}"#),
    ]);

    let body = fetch(&base_url).await.expect("request should succeed");

    assert_eq!(body, json!([]));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn resends_a_read_whose_connection_was_dropped() {
    let (base_url, requests) = serve(vec![
        reply(DROPPED, None, ""),
        reply(
            OK,
            None,
            r#"{"status":"success","value":[{"meet":"Test Meet"}]}"#,
        ),
    ]);

    let body = fetch(&base_url).await.expect("request should succeed");

    assert_eq!(body, json!([{ "meet": "Test Meet" }]));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn gives_up_on_a_connection_that_keeps_dropping() {
    let (base_url, requests) = serve(vec![
        reply(DROPPED, None, ""),
        reply(DROPPED, None, ""),
        reply(DROPPED, None, ""),
        reply(OK, None, r#"{"status":"success","value":[]}"#),
    ]);

    let error = fetch(&base_url).await.expect_err("request should fail");

    assert_eq!(
        error.to_string(),
        "The connection to MeetCal dropped while reading reference:clubAthletes. Check your \
         internet connection and try again."
    );
    assert_eq!(requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn a_dropped_action_or_mutation_is_not_sent_again() {
    for endpoint in [Endpoint::Action, Endpoint::Mutation] {
        let (base_url, requests) = serve(vec![
            reply(DROPPED, None, ""),
            reply(OK, None, r#"{"status":"success","value":{}}"#),
        ]);
        let answer =
            call_function::<Value>(&base_url, endpoint, "apiTokens:revoke", &json!({}), None).await;
        assert!(answer.is_err());
        assert_eq!(requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
async fn gives_up_after_the_retry_limit() {
    let (base_url, requests) = serve(vec![
        reply(RATE_LIMITED, Some("1"), r#"{"error":"rate limited"}"#),
        reply(RATE_LIMITED, Some("0"), r#"{"error":"rate limited"}"#),
        reply(RATE_LIMITED, Some("7"), r#"{"error":"rate limited"}"#),
        reply(OK, None, r#"{"status":"success","value":[]}"#),
    ]);

    let error = fetch(&base_url).await.expect_err("request should fail");

    assert_eq!(
        error.to_string(),
        "The MeetCal API is rate limiting requests right now; try again in 7 seconds"
    );
    assert!(format!("{error:#}").contains("reference:clubAthletes returned 429 Too Many Requests"));
    assert_eq!(requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn does_not_retry_a_404() {
    let (base_url, requests) = serve(vec![
        reply(NOT_FOUND, Some("1"), r#"{"error":"not found"}"#),
        reply(OK, None, r#"{"status":"success","value":[]}"#),
    ]);

    let error = fetch(&base_url).await.expect_err("request should fail");

    assert_eq!(
        error.to_string(),
        "MeetCal query reference:clubAthletes returned an error"
    );
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn explains_a_query_that_failed_without_retrying() {
    let (base_url, requests) = serve(vec![
        reply(
            FUNCTION_FAILED,
            None,
            r#"{"status":"error","errorMessage":"Server Error","errorData":{"status":400,"error":"club must not be empty"}}"#,
        ),
        reply(OK, None, r#"{"status":"success","value":[]}"#),
    ]);

    let error = fetch(&base_url).await.expect_err("request should fail");

    assert_eq!(
        error.to_string(),
        "MeetCal could not answer reference:clubAthletes: club must not be empty"
    );
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn pages_through_a_paged_query_with_its_cursor() {
    let (base_url, requests) = serve(vec![
        reply(
            OK,
            None,
            r#"{"status":"success","value":{"json":"[{\"meet\":\"Meet B\"}]","cursor":"c1","isDone":false}}"#,
        ),
        reply(RATE_LIMITED, Some("1"), r#"{"error":"rate limited"}"#),
        reply(
            OK,
            None,
            r#"{"status":"success","value":{"json":"[{\"meet\":\"Meet A\"}]","cursor":"c2","isDone":true}}"#,
        ),
    ]);

    let rows: Vec<Value> = query_all_pages_from(
        &base_url,
        &Access::anonymous(),
        queries::CLUB_ATHLETES,
        &json!({ "club": "Test Barbell" }),
    )
    .await
    .expect("paging should succeed");

    assert_eq!(rows, [json!({"meet": "Meet B"}), json!({"meet": "Meet A"})]);
    assert_eq!(
        request_bodies(&requests)
            .iter()
            .map(|body| body["args"].clone())
            .collect::<Vec<_>>(),
        [
            json!({"club": "Test Barbell", "cursor": null}),
            json!({"club": "Test Barbell", "cursor": "c1"}),
            json!({"club": "Test Barbell", "cursor": "c1"}),
        ]
    );
}

#[tokio::test]
async fn actions_and_mutations_are_sent_once() {
    for (endpoint, function) in [
        (Endpoint::Action, "deviceLogin:poll"),
        (Endpoint::Mutation, "apiTokens:revoke"),
    ] {
        for (status, retry_after) in [(RATE_LIMITED, Some("1")), (UNAVAILABLE, None)] {
            let (base_url, requests) = serve(vec![
                reply(status, retry_after, r#"{"error":"busy"}"#),
                reply(OK, None, r#"{"status":"success","value":null}"#),
            ]);

            let answer =
                call_function::<Value>(&base_url, endpoint, function, &json!({}), None).await;

            assert!(answer.is_err(), "{function} {status}");
            assert_eq!(
                requests.lock().unwrap().len(),
                1,
                "{function} {status} was sent again"
            );
        }
    }
}

#[tokio::test]
async fn port_probes_take_no_scripted_reply() {
    use std::io::{Read as _, Write as _};
    use std::net::{Shutdown, TcpStream};

    let (base_url, requests) = serve(vec![reply(
        OK,
        None,
        r#"{"status":"success","value":[{"meet":"Test Meet"}],"logLines":[]}"#,
    )]);
    let address = base_url.trim_start_matches("http://");
    let mut silent = TcpStream::connect(address).unwrap();
    silent.shutdown(Shutdown::Write).unwrap();
    let mut get = TcpStream::connect(address).unwrap();
    get.write_all(b"GET / HTTP/1.1\r\nHost: probe\r\n\r\n")
        .unwrap();
    for probe in [&mut silent, &mut get] {
        let mut answer = String::new();
        probe.read_to_string(&mut answer).unwrap();
        assert!(answer.contains(NOT_FOUND), "{answer}");
    }

    let body = fetch(&base_url)
        .await
        .expect("the CLI's request gets the scripted reply");

    assert_eq!(body, json!([{ "meet": "Test Meet" }]));
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn asks_for_a_compressed_answer_and_reads_it() {
    let (base_url, requests) = serve(vec![
        reply(
            OK,
            None,
            r#"{"status":"success","value":[{"meet":"Test Meet"}]}"#,
        )
        .gzipped(),
    ]);

    let body = fetch(&base_url).await.expect("a compressed answer is read");

    assert_eq!(body, json!([{ "meet": "Test Meet" }]));
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert!(
        requests[0]
            .to_ascii_lowercase()
            .contains("accept-encoding: gzip"),
        "{}",
        requests[0]
    );
}

#[tokio::test]
async fn resends_a_read_whose_answer_was_cut_short() {
    let rows = r#"{"status":"success","value":[{"meet":"Test Meet"}]}"#;
    let (base_url, requests) = serve(vec![
        reply(OK, None, rows).cut_after(20),
        reply(OK, None, rows).gzipped().cut_after(10),
        reply(OK, None, rows).gzipped(),
    ]);

    let body = fetch(&base_url)
        .await
        .expect("the third answer arrives whole");

    assert_eq!(body, json!([{ "meet": "Test Meet" }]));
    assert_eq!(requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn an_answer_cut_short_every_time_says_to_check_the_connection() {
    let rows = r#"{"status":"success","value":[]}"#;
    let (base_url, requests) = serve(vec![
        reply(OK, None, rows).cut_after(5),
        reply(OK, None, rows).cut_after(5),
        reply(OK, None, rows).cut_after(5),
    ]);

    let error = fetch(&base_url).await.expect_err("every answer is cut");

    assert_eq!(
        error.to_string(),
        "The connection to MeetCal dropped while reading reference:clubAthletes. Check your \
         internet connection and try again."
    );
    assert_eq!(requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn an_unreachable_deployment_says_to_check_the_connection() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);

    let error = fetch(&base_url).await.expect_err("nothing listens there");

    assert_eq!(
        error.to_string(),
        "Could not reach MeetCal. Check your internet connection and try again."
    );
    assert!(
        format!("{error:#}").contains("error sending request"),
        "{error:#}"
    );
}
