use super::models::MeetQuery;
use super::ui::{DataStatus, TableSkeleton};
use crate::utils::api::{Query, query_with};
use anyhow::Result;
use futures::future::{AbortHandle, LocalBoxFuture, abortable};
use leptos::prelude::*;
use leptos::task::spawn_local;
use std::fmt::Display;
use std::future::Future;

#[derive(Debug, PartialEq)]
pub(crate) enum LoadState<'a, T> {
    Idle,
    Loading,
    Failed(&'a str),
    Ready(&'a T),
}

pub(crate) struct Load<K: Send + Sync + 'static, T: Send + Sync + 'static> {
    key: Memo<Option<K>>,
    answer: RwSignal<Option<(K, Result<T, String>)>>,
    attempts: RwSignal<u64>,
}

impl<K: Send + Sync + 'static, T: Send + Sync + 'static> Clone for Load<K, T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<K: Send + Sync + 'static, T: Send + Sync + 'static> Copy for Load<K, T> {}

impl<K, T> Load<K, T>
where
    K: Clone + PartialEq + Send + Sync + 'static,
    T: Send + Sync + 'static,
{
    pub(crate) fn new<Fut>(
        key: impl Fn() -> Option<K> + Send + Sync + 'static,
        fetch: impl Fn(K) -> Fut + 'static,
    ) -> Self
    where
        Fut: Future<Output = Result<T>> + 'static,
    {
        let key = Memo::new(move |_| key());
        let answer = RwSignal::new(None::<(K, Result<T, String>)>);
        let attempts = RwSignal::new(0_u64);
        let load = Self {
            key,
            answer,
            attempts,
        };
        run_each_request(
            attempts,
            Box::new(move || {
                let request = key.get();
                answer.set(None);
                let request = request?;
                let fetching = untrack(|| fetch(request.clone()));
                Some(Box::pin(async move {
                    let result = fetching.await.map_err(|error| error.to_string());
                    answer.try_set(Some((request, result)));
                }))
            }),
            Box::new(move || load.retry_failed()),
        );
        load
    }

    pub(crate) fn with<R>(&self, read: impl FnOnce(LoadState<'_, T>) -> R) -> R {
        let key = self.key.get();
        self.answer
            .with(|answer| read(current_state(answer.as_ref(), key.as_ref())))
    }

    pub(crate) fn asks(&self, request: &K) -> bool {
        self.key
            .with_untracked(|current| current.as_ref() == Some(request))
    }

    pub(crate) fn retry(&self) {
        self.attempts.try_update(|count| *count += 1);
    }

    pub(crate) fn retry_failed(&self) {
        let failed = self
            .answer
            .try_with_untracked(|answer| matches!(answer, Some((_, Err(_)))))
            .unwrap_or(false);
        if failed {
            self.retry();
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "`Load` runs its requests here, and aborts one its page no longer wants"
)]
fn run_each_request(
    attempts: RwSignal<u64>,
    start: Box<dyn Fn() -> Option<LocalBoxFuture<'static, ()>>>,
    retry_failed: Box<dyn Fn()>,
) {
    let in_flight = StoredValue::new_local(None::<AbortHandle>);
    Effect::new(move |_| {
        attempts.track();
        if let Some(previous) = in_flight.try_update_value(Option::take).flatten() {
            previous.abort();
        }
        let Some(request) = start() else {
            return;
        };
        let (request, handle) = abortable(request);
        in_flight.set_value(Some(handle));
        spawn_local(async move {
            let _ = request.await;
        });
    });
    let retry_failed = StoredValue::new_local(retry_failed);
    let reconnect = StoredValue::new_local(None::<WindowListenerHandle>);
    Effect::new(move |_| {
        reconnect.set_value(Some(window_event_listener(leptos::ev::online, move |_| {
            retry_failed.with_value(|retry| retry());
        })));
    });
    on_cleanup(move || {
        if let Some(listener) = reconnect.try_update_value(Option::take).flatten() {
            listener.remove();
        }
        if let Some(request) = in_flight.try_update_value(Option::take).flatten() {
            request.abort();
        }
    });
}

fn current_state<'a, K: PartialEq, T>(
    answer: Option<&'a (K, Result<T, String>)>,
    key: Option<&K>,
) -> LoadState<'a, T> {
    let Some(key) = key else {
        return LoadState::Idle;
    };
    match answer {
        Some((answered, result)) if answered == key => match result {
            Ok(value) => LoadState::Ready(value),
            Err(error) => LoadState::Failed(error),
        },
        _ => LoadState::Loading,
    }
}

pub(crate) fn load_query<T>(query: Query) -> Load<(), T>
where
    T: serde::de::DeserializeOwned + Send + Sync + 'static,
{
    Load::new(
        || Some(()),
        move |()| async move { crate::utils::api::query(query).await },
    )
}

pub(crate) fn load_rows<T>(query: Query, shown: fn(T) -> T) -> Load<(), Vec<T>>
where
    T: serde::de::DeserializeOwned + Send + Sync + 'static,
{
    Load::new(
        || Some(()),
        move |()| async move {
            crate::utils::api::query::<Vec<T>>(query)
                .await
                .map(|rows| rows.into_iter().map(shown).collect())
        },
    )
}

pub(crate) async fn load_meet_data<T: serde::de::DeserializeOwned>(
    meet: String,
    query: Query,
) -> Result<Vec<T>> {
    query_with(query, &MeetQuery { meet }).await
}

pub(crate) fn load_error(
    label: &str,
    error: impl Display,
    retry: impl Fn() + Send + Sync + 'static,
) -> AnyView {
    view! {
        <div class="data-status error" role="alert">
            <p>{format!("Could not load {label}: {error}")}</p>
            <button class="data-retry-button" type="button" on:click=move |_| retry()>
                "Try again"
            </button>
        </div>
    }
    .into_any()
}

fn idle_prompt(prompt: Option<&'static str>) -> AnyView {
    prompt
        .map(|message| view! { <DataStatus message /> })
        .into_any()
}

pub(crate) fn table_response<K, T>(
    load: Load<K, Vec<T>>,
    prompt: Option<&'static str>,
    columns: usize,
    label: &'static str,
    render: impl FnOnce(&[T]) -> AnyView,
) -> AnyView
where
    K: Clone + PartialEq + Send + Sync + 'static,
    T: Send + Sync + 'static,
{
    load.with(|state| match state {
        LoadState::Idle => idle_prompt(prompt),
        LoadState::Loading => view! { <TableSkeleton columns /> }.into_any(),
        LoadState::Failed(error) => load_error(label, error, move || load.retry()),
        LoadState::Ready(rows) => render(rows),
    })
}

pub(crate) fn select_response<K, T>(
    load: Load<K, Vec<T>>,
    prompt: Option<&'static str>,
    loading_message: &'static str,
    label: &'static str,
    render: impl FnOnce(&[T]) -> AnyView,
) -> AnyView
where
    K: Clone + PartialEq + Send + Sync + 'static,
    T: Send + Sync + 'static,
{
    load.with(|state| match state {
        LoadState::Idle => idle_prompt(prompt),
        LoadState::Loading => view! { <DataStatus message=loading_message /> }.into_any(),
        LoadState::Failed(error) => load_error(label, error, move || load.retry()),
        LoadState::Ready(rows) => render(rows),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_answer_to_the_current_request_is_shown() {
        let meet_a = ("Meet A".to_owned(), Ok(vec![1, 2]));
        assert_eq!(
            current_state(Some(&meet_a), Some(&"Meet A".to_owned())),
            LoadState::Ready(&vec![1, 2])
        );
        assert_eq!(
            current_state(Some(&meet_a), Some(&"Meet B".to_owned())),
            LoadState::Loading
        );
        assert_eq!(
            current_state::<String, Vec<i32>>(None, Some(&"Meet A".to_owned())),
            LoadState::Loading
        );
    }

    #[test]
    fn nothing_asked_is_idle_whatever_was_answered_before() {
        let meet_a = ("Meet A".to_owned(), Ok(vec![1, 2]));
        assert_eq!(current_state(Some(&meet_a), None), LoadState::Idle);
        assert_eq!(
            current_state::<String, Vec<i32>>(None, None),
            LoadState::Idle
        );
    }

    #[test]
    fn a_failed_answer_for_the_current_request_is_its_error() {
        let failed: (u8, Result<Vec<i32>, String>) = (1, Err("offline".to_owned()));
        assert_eq!(
            current_state(Some(&failed), Some(&1)),
            LoadState::Failed("offline")
        );
        assert_eq!(current_state(Some(&failed), Some(&2)), LoadState::Loading);
    }
}
