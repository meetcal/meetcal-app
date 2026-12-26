use std::path::{Path, PathBuf};

use crate::support::answers::pass_until;
use crate::support::login::{FAR_FUTURE, saved_login};
use crate::support::requests::request_bodies;
use crate::support::run::scratch;
use crate::support::server::{OK, reply, serve};
use meetcal::commands::login::logout;
use meetcal::utils::access::Access;
use meetcal::utils::backend::{queries, query_from};
use meetcal::utils::cache::Cache;
use meetcal::utils::credentials::{self, Credentials};
use serde_json::{Value, json};

fn tagged(etag: &str, rows: &str) -> String {
    json!({"status": "success", "value": {"etag": etag, "json": rows}}).to_string()
}

fn unchanged(etag: &str) -> String {
    json!({"status": "success", "value": {"etag": etag}}).to_string()
}

fn in_an_hour() -> i64 {
    chrono::Utc::now().timestamp_millis() + 3_600_000
}

async fn schedule(base_url: &str, access: &Access) -> Value {
    query_from(
        base_url,
        access,
        queries::MEET_SCHEDULE.reading::<Value>(),
        &json!({"meet": "Test Meet"}),
    )
    .await
    .unwrap()
}

async fn records(base_url: &str, access: &Access) -> Value {
    query_from(
        base_url,
        access,
        queries::RECORDS.reading::<Value>(),
        &json!({}),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_kept_answer_is_revalidated_instead_of_downloaded_again() {
    let dir = scratch("answer-cache-revalidated");
    let (base_url, requests) = serve(vec![
        reply(OK, None, tagged("\"e1\"", r#"[{"session":1}]"#)),
        reply(OK, None, unchanged("\"e1\"")),
        reply(OK, None, tagged("\"e2\"", r#"[{"session":2}]"#)),
        reply(OK, None, unchanged("\"e2\"")),
    ]);
    let run = || Access::anonymous().with_cache(Cache::at(dir.clone()));

    assert_eq!(schedule(&base_url, &run()).await, json!([{"session": 1}]));
    assert_eq!(schedule(&base_url, &run()).await, json!([{"session": 1}]));
    assert_eq!(schedule(&base_url, &run()).await, json!([{"session": 2}]));
    assert_eq!(schedule(&base_url, &run()).await, json!([{"session": 2}]));

    let sent: Vec<Value> = request_bodies(&requests)
        .into_iter()
        .map(|body| body["args"].clone())
        .collect();
    assert_eq!(
        sent,
        [
            json!({"meet": "Test Meet"}),
            json!({"meet": "Test Meet", "ifNoneMatch": "\"e1\""}),
            json!({"meet": "Test Meet", "ifNoneMatch": "\"e1\""}),
            json!({"meet": "Test Meet", "ifNoneMatch": "\"e2\""}),
        ]
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_corrupt_kept_answer_is_downloaded_again() {
    let dir = scratch("answer-cache-corrupt");
    let (base_url, requests) = serve(vec![
        reply(OK, None, tagged("\"e1\"", "[1]")),
        reply(OK, None, tagged("\"e1\"", "[1]")),
    ]);
    let run = || Access::anonymous().with_cache(Cache::at(dir.clone()));
    assert_eq!(schedule(&base_url, &run()).await, json!([1]));
    for entry in std::fs::read_dir(dir.join("answers").join("public")).unwrap() {
        std::fs::write(entry.unwrap().path(), "{\"etag\": \"\\\"e1\\\"\", \"js").unwrap();
    }

    assert_eq!(schedule(&base_url, &run()).await, json!([1]));

    assert_eq!(
        request_bodies(&requests)[1]["args"],
        json!({"meet": "Test Meet"})
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn the_pass_is_kept_until_it_rotates_with_the_premium_answers_read_with_it() {
    let dir = scratch("answer-cache-pass");
    let (base_url, requests) = serve(vec![
        pass_until("p1", in_an_hour()),
        reply(OK, None, tagged("\"e1\"", "[1]")),
        reply(OK, None, unchanged("\"e1\"")),
    ]);
    let (_, run) = saved_runs(&dir, &base_url);

    assert_eq!(records(&base_url, &run()).await, json!([1]));
    assert_eq!(records(&base_url, &run()).await, json!([1]));

    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 3, "the second run fetched the pass again");
    assert_eq!(bodies[0]["path"], "accessPass:pass");
    assert_eq!(bodies[1]["args"], json!({"pass": "p1"}));
    assert_eq!(
        bodies[2]["args"],
        json!({"pass": "p1", "ifNoneMatch": "\"e1\""})
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn switching_logins_discards_premium_answers_even_when_the_daily_pass_is_the_same() {
    let dir = scratch("answer-cache-switch");
    let (base_url, requests) = serve(vec![
        pass_until("shared", in_an_hour()),
        reply(OK, None, tagged("\"first\"", "[1]")),
        pass_until("shared", in_an_hour()),
        reply(OK, None, tagged("\"second\"", "[2]")),
    ]);
    let (login, run) = saved_runs(&dir, &base_url);
    assert_eq!(records(&base_url, &run()).await, json!([1]));
    let other = Credentials {
        token: "jwt-2".to_string(),
        token_id: "tid-2".to_string(),
        expires_at: FAR_FUTURE,
        deployment: base_url.clone(),
    };
    credentials::save(&login, &other).unwrap();
    assert_eq!(records(&base_url, &run()).await, json!([2]));
    assert_eq!(
        request_bodies(&requests)[3]["args"],
        json!({"pass": "shared"})
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_rotated_pass_drops_the_premium_answers_read_with_the_old_one() {
    let dir = scratch("answer-cache-rotated");
    let (base_url, requests) = serve(vec![
        pass_until("p1", 1_000),
        reply(OK, None, tagged("\"e1\"", "[1]")),
        pass_until("p2", in_an_hour()),
        reply(OK, None, tagged("\"e1\"", "[1]")),
    ]);
    let (_, run) = saved_runs(&dir, &base_url);

    records(&base_url, &run()).await;
    hold_expires(&dir.join("cache"));
    records(&base_url, &run()).await;

    let bodies = request_bodies(&requests);
    assert_eq!(bodies[2]["path"], "accessPass:pass");
    assert_eq!(bodies[3]["args"], json!({"pass": "p2"}));
    std::fs::remove_dir_all(dir).unwrap();
}

fn saved_runs(dir: &Path, base_url: &str) -> (PathBuf, impl Fn() -> Access + use<>) {
    let login = saved_login(&dir.join("config"), base_url, FAR_FUTURE);
    let cache = dir.join("cache");
    let saved = login.clone();
    (login, move || {
        Access::from_file(saved.clone()).with_cache(Cache::at(cache.clone()))
    })
}

fn hold_expires(cache: &Path) {
    let path = cache.join("pass.json");
    let mut stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    stored["until"] = json!(1);
    std::fs::write(&path, stored.to_string()).unwrap();
}

#[tokio::test]
async fn a_pass_whose_rotation_is_already_past_is_held_for_the_minimum() {
    let dir = scratch("answer-cache-late-rotation");
    let (base_url, requests) = serve(vec![
        pass_until("p1", 1_000),
        reply(OK, None, tagged("\"e1\"", "[1]")),
        reply(OK, None, unchanged("\"e1\"")),
    ]);
    let (_, run) = saved_runs(&dir, &base_url);

    records(&base_url, &run()).await;
    records(&base_url, &run()).await;

    let bodies = request_bodies(&requests);
    assert_eq!(bodies.len(), 3, "the second run fetched the pass again");
    assert_eq!(
        bodies[2]["args"],
        json!({"pass": "p1", "ifNoneMatch": "\"e1\""})
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_premium_answer_read_without_a_pass_is_not_kept() {
    let dir = scratch("answer-cache-passless");
    let (base_url, requests) = serve(vec![
        reply(OK, None, tagged("\"e1\"", "[1]")),
        reply(OK, None, tagged("\"e1\"", "[1]")),
    ]);
    let run = || Access::anonymous().with_cache(Cache::at(dir.clone()));

    records(&base_url, &run()).await;
    records(&base_url, &run()).await;

    assert_eq!(request_bodies(&requests)[1]["args"], json!({}));
    assert!(!dir.join("answers").join("premium").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn logging_out_drops_the_pass_and_the_premium_answers_but_not_the_public_ones() {
    let dir = scratch("answer-cache-logout");
    let (base_url, _requests) = serve(vec![
        pass_until("p1", in_an_hour()),
        reply(OK, None, tagged("\"e1\"", "[1]")),
        reply(OK, None, tagged("\"e2\"", "[2]")),
    ]);
    let login = saved_login(&dir.join("config"), &base_url, FAR_FUTURE);
    let cache = Cache::at(dir.join("cache"));
    let access = Access::from_file(login.clone()).with_cache(cache.clone());
    records(&base_url, &access).await;
    schedule(&base_url, &access).await;
    let premium = dir.join("cache").join("answers").join("premium");
    let pass = dir.join("cache").join("pass.json");
    assert!(premium.exists() && pass.exists());

    let expired = Credentials {
        token: "jwt-1".to_string(),
        token_id: "tid-1".to_string(),
        expires_at: 1,
        deployment: base_url.clone(),
    };
    credentials::save(&login, &expired).unwrap();
    logout(&login, Some(&cache), &mut Vec::new()).await.unwrap();

    assert!(!premium.exists());
    assert!(!pass.exists());
    assert!(dir.join("cache").join("answers").join("public").exists());
    std::fs::remove_dir_all(dir).unwrap();
}
