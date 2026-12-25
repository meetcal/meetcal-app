use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::task::JoinSet;

use super::catalog::Query;
use super::{convex_url, default_access, query_from};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    pub(crate) json: String,
    pub(crate) cursor: String,
    pub(crate) is_done: bool,
}

pub(crate) const CONCURRENT_READS: usize = 12;

pub(crate) async fn query_each<T>(query: Query, args: Vec<Value>) -> Result<Vec<T>>
where
    T: DeserializeOwned + Send + 'static,
{
    let jobs = args.into_iter().map(move |args| async move {
        query_from::<T, _>(&convex_url(), default_access(), query, &args).await
    });
    in_order(CONCURRENT_READS, jobs).await
}

pub(crate) async fn in_order<T, Fut>(
    limit: usize,
    jobs: impl IntoIterator<Item = Fut>,
) -> Result<Vec<T>>
where
    T: Send + 'static,
    Fut: Future<Output = Result<T>> + Send + 'static,
{
    let mut pending = jobs.into_iter().enumerate();
    let mut running = JoinSet::new();
    let mut answers: Vec<(usize, T)> = Vec::new();
    loop {
        while running.len() < limit.max(1)
            && let Some((index, job)) = pending.next()
        {
            running.spawn(async move { (index, job.await) });
        }
        let Some(finished) = running.join_next().await else {
            break;
        };
        let (index, answer) = finished.context("A MeetCal read stopped before it finished")?;
        answers.push((index, answer?));
    }
    answers.sort_by_key(|(index, _)| *index);
    Ok(answers.into_iter().map(|(_, answer)| answer).collect())
}

pub(crate) enum PagesRead<T> {
    All(Vec<T>),
    CutShort(Vec<T>),
}

pub(crate) fn unfinished(function: &str, max_pages: usize) -> anyhow::Error {
    anyhow!("MeetCal query {function} did not finish within {max_pages} pages")
}

pub(crate) async fn collect_pages_within<T, F, Fut>(
    function: &str,
    max_pages: usize,
    mut fetch: F,
) -> Result<PagesRead<T>>
where
    T: DeserializeOwned,
    F: FnMut(Option<String>) -> Fut,
    Fut: Future<Output = Result<Page>>,
{
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..max_pages {
        let page = fetch(cursor.take()).await?;
        let mut batch: Vec<T> = serde_json::from_str(&page.json)
            .with_context(|| format!("Unexpected answer from MeetCal query {function}"))?;
        rows.append(&mut batch);
        if page.is_done {
            return Ok(PagesRead::All(rows));
        }
        cursor = Some(page.cursor);
    }
    Ok(PagesRead::CutShort(rows))
}

#[cfg(test)]
mod tests {
    use super::super::catalog::queries;
    use super::super::wire::{QueryResponse, read_answer};
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    fn answer(value: Value) -> QueryResponse {
        serde_json::from_value(value).unwrap()
    }

    fn page(rows: &[u32], cursor: &str, is_done: bool) -> Page {
        Page {
            json: serde_json::to_string(rows).unwrap(),
            cursor: cursor.to_string(),
            is_done,
        }
    }

    #[test]
    fn a_page_is_a_value_answer_carrying_its_rows_as_json_text() {
        let page: Page = read_answer(
            queries::MEET_NAMES_PAGE,
            answer(json!({"status": "success", "value": {
                "json": "[1,2]", "cursor": "c1", "isDone": false
            }})),
        )
        .unwrap();
        assert_eq!(page.json, "[1,2]");
        assert_eq!(page.cursor, "c1");
        assert!(!page.is_done);

        for value in [
            json!([1, 2]),
            json!({"json": "[]", "isDone": true}),
            json!({"json": "[]", "cursor": "c", "isDone": "yes"}),
            json!({"json": [], "cursor": "c", "isDone": true}),
        ] {
            let error = read_answer::<Page>(
                queries::MEET_NAMES_PAGE,
                answer(json!({"status": "success", "value": value})),
            )
            .unwrap_err();
            assert_eq!(
                error.to_string(),
                "Unexpected answer from MeetCal query meets:namesPage"
            );
        }
    }

    #[tokio::test]
    async fn pages_are_read_from_a_null_cursor_until_one_is_done() {
        let mut pages = vec![
            page(&[3], "c1", false),
            page(&[], "c2", false),
            page(&[2, 1], "c3", true),
        ]
        .into_iter();
        let mut cursors = Vec::new();
        let read = collect_pages_within::<u32, _, _>("test:paged", 3, |cursor| {
            cursors.push(cursor);
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert!(matches!(read, PagesRead::All(rows) if rows == [3, 2, 1]));
        assert_eq!(
            cursors,
            [None, Some("c1".to_string()), Some("c2".to_string())]
        );
    }

    #[tokio::test]
    async fn a_read_stopped_at_its_page_limit_keeps_the_rows_it_read() {
        let mut pages = vec![
            page(&[1, 2], "c1", false),
            page(&[3], "c2", false),
            page(&[4], "c3", true),
        ]
        .into_iter();
        let read = collect_pages_within::<u32, _, _>("test:paged", 2, |_| {
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert!(matches!(read, PagesRead::CutShort(rows) if rows == vec![1, 2, 3]));

        let mut pages = vec![page(&[1], "c1", false), page(&[2], "c2", true)].into_iter();
        let read = collect_pages_within::<u32, _, _>("test:paged", 2, |_| {
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert!(matches!(read, PagesRead::All(rows) if rows == vec![1, 2]));
    }

    #[tokio::test]
    async fn a_malformed_or_failed_page_fails_the_whole_read() {
        let mut pages = vec![
            page(&[1], "c1", false),
            Page {
                json: "{}".to_string(),
                cursor: "c2".to_string(),
                is_done: true,
            },
        ]
        .into_iter();
        let error = collect_pages_within::<u32, _, _>("test:paged", 9, |_| {
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .err()
        .expect("the page fails the read");
        assert_eq!(
            error.to_string(),
            "Unexpected answer from MeetCal query test:paged"
        );

        let mut calls = 0;
        let error = collect_pages_within::<u32, _, _>("test:paged", 9, |_| {
            calls += 1;
            let result = if calls == 1 {
                Ok(page(&[1], "c1", false))
            } else {
                Err(anyhow!("MeetCal could not answer test:paged: boom"))
            };
            async move { result }
        })
        .await
        .err()
        .expect("the page fails the read");
        assert_eq!(calls, 2);
        assert_eq!(
            error.to_string(),
            "MeetCal could not answer test:paged: boom"
        );
    }

    #[tokio::test]
    async fn bounded_reads_answer_in_order_and_never_exceed_the_limit() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let (running, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let jobs = (0..20u64).map(|n| {
            let (running, most) = (Arc::clone(&running), Arc::clone(&most));
            async move {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20 - n)).await;
                running.fetch_sub(1, Ordering::SeqCst);
                Ok(n)
            }
        });
        let answers = in_order(3, jobs).await.unwrap();
        assert_eq!(answers, (0..20).collect::<Vec<u64>>());
        assert_eq!(most.load(Ordering::SeqCst), 3);

        assert!(
            in_order::<u32, std::future::Ready<Result<u32>>>(3, [])
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn one_failed_read_fails_them_all() {
        let jobs = (0..5u32).map(|n| async move {
            if n == 2 {
                Err(anyhow!("MeetCal could not answer test:batch: boom"))
            } else {
                Ok(n)
            }
        });
        let error = in_order(2, jobs).await.unwrap_err();
        assert_eq!(
            error.to_string(),
            "MeetCal could not answer test:batch: boom"
        );
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;
    use serde_json::json;

    proptest! {
        #![proptest_config(fuzz_config())]
    }
}
