use super::*;
use crate::auth::KeptForUser;
use crate::utils::error::{Error, Result};
use crate::utils::http::Failure;
use futures::future::{FutureExt, LocalBoxFuture, Shared};
use meetcal_wire::answers::{AccessPass, Entitlement};
use meetcal_wire::envelope::FunctionError;
use meetcal_wire::query::REFRESH_ENTITLEMENT;
use serde_json::{Map, Value};
use std::{cell::RefCell, time::Duration};

pub(super) const PASS_ARGUMENT: &str = "pass";

pub(super) const MIN_PASS_HOLD_MS: f64 = 5.0 * 60.0 * 1000.0;

pub(super) const PASS_WAIT_MS: f64 = 3000.0;

pub(super) const REFUSED_READ_PASS_WAIT_MS: f64 = 15.0 * 1000.0;

pub(super) const PASS_FETCH_BACKOFF_MS: f64 = 60.0 * 1000.0;

pub(super) async fn send_with_pass(
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    timeout: Duration,
) -> Result<QueryResponse> {
    let generation = ACCESS_PASS_STATE.with_borrow(|state| state.generation);
    let check_user = || {
        if ACCESS_PASS_STATE.with_borrow(|state| state.generation) != generation {
            return Err(Error::new(ACCESS_UNAVAILABLE_MESSAGE));
        }
        Ok(())
    };
    let held = current_pass().await;
    check_user()?;
    if held.is_none() && is_offline() {
        let failure = Failure::Unreachable("offline without an access pass".to_owned());
        return Err(transport_error(function, &failure));
    }
    read_with_pass(
        function,
        held,
        async |refused| renewed_pass(refused.as_deref()).await,
        async |pass| {
            check_user()?;
            let response =
                post_within(endpoint, function, &with_pass(args, &pass), None, timeout).await?;
            check_user()?;
            Ok(response)
        },
    )
    .await
}

pub(super) async fn read_with_pass(
    function: &str,
    held: Option<String>,
    renew: impl AsyncFn(Option<String>) -> Result<String, PassRefusal>,
    send: impl AsyncFn(String) -> Result<QueryResponse>,
) -> Result<QueryResponse> {
    let Some(held) = held else {
        return match renew(None).await {
            Ok(pass) => send(pass).await,
            Err(PassRefusal::Unavailable(message)) => Err(Error::new(message)),
            Err(PassRefusal::SignedOut | PassRefusal::SubscriptionRequired) => {
                Ok(access_pass_required())
            }
        };
    };
    let response = send(held.clone()).await?;
    if !is_pass_refused(&response) {
        return Ok(response);
    }
    let fresh = match renew(Some(held)).await {
        Ok(fresh) => fresh,
        Err(PassRefusal::Unavailable(message)) => return Err(Error::new(message)),
        Err(PassRefusal::SignedOut | PassRefusal::SubscriptionRequired) => return Ok(response),
    };
    leptos::logging::warn!(
        "Convex refused the access pass for {function}; reading again with a fresh one"
    );
    send(fresh).await
}

fn access_pass_required() -> QueryResponse {
    QueryResponse::Error(FunctionError::refused(401, "access pass required"))
}

pub(super) fn with_pass(args: &Value, pass: &str) -> Value {
    let mut args = args.clone();
    if let Some(fields) = args.as_object_mut() {
        fields.insert(PASS_ARGUMENT.to_owned(), Value::from(pass));
    }
    args
}

pub(super) fn is_pass_refused(response: &QueryResponse) -> bool {
    matches!(response.status(), Some(401 | 403))
}

#[derive(Debug, PartialEq)]
pub(super) enum PassAnswer {
    Granted(AccessPass),
    SubscriptionRequired,
    SignedOut,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PassRefusal {
    SignedOut,
    SubscriptionRequired,
    Unavailable(String),
}

pub(crate) const ACCESS_UNAVAILABLE_MESSAGE: &str =
    "MeetCal couldn't check your subscription right now; please try again";

pub(super) fn read_pass_answer(response: QueryResponse) -> Result<PassAnswer> {
    match response.status() {
        Some(403) => return Ok(PassAnswer::SubscriptionRequired),
        Some(401) => return Ok(PassAnswer::SignedOut),
        Some(_) | None => {}
    }
    let pass = queries::ACCESS_PASS.read(&*response.value()?)?;
    if pass.pass.is_empty() {
        return Err(Error::new("malformed access pass"));
    }
    Ok(PassAnswer::Granted(pass))
}

pub(super) async fn request_access_pass(token: &str) -> Result<PassAnswer> {
    let response = post(
        Endpoint::Query,
        queries::ACCESS_PASS.function,
        &Value::Object(Map::new()),
        Some(token),
    )
    .await?;
    read_pass_answer(response)
}

pub(super) async fn refresh_entitlement(token: &str) -> Result<bool> {
    let response = post(
        Endpoint::Action,
        REFRESH_ENTITLEMENT,
        &Value::Object(Map::new()),
        Some(token),
    )
    .await?;
    read_entitlement(response)
}

pub(super) fn read_entitlement(response: QueryResponse) -> Result<bool> {
    let entitlement: Entitlement = answered(REFRESH_ENTITLEMENT, response)??;
    Ok(entitlement.active)
}

pub(super) fn unavailable(error: &Error) -> PassRefusal {
    leptos::logging::warn!("No access pass: {error}");
    PassRefusal::Unavailable(ACCESS_UNAVAILABLE_MESSAGE.to_owned())
}

pub(super) fn refusal_of(answer: Result<PassAnswer>) -> Result<AccessPass, PassRefusal> {
    match answer {
        Ok(PassAnswer::Granted(pass)) => Ok(pass),
        Ok(PassAnswer::SubscriptionRequired) => Err(PassRefusal::SubscriptionRequired),
        Ok(PassAnswer::SignedOut) => Err(PassRefusal::SignedOut),
        Err(error) => Err(unavailable(&error)),
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "the pass fetch tells a signed-out user from a token that could not be fetched"
)]
async fn pass_request_token() -> Result<String, PassRefusal> {
    crate::auth::requested_session_token()
        .await
        .map_err(|error| unavailable(&error))?
        .ok_or(PassRefusal::SignedOut)
}

pub(super) async fn fetch_access_pass() -> Result<AccessPass, PassRefusal> {
    let token = pass_request_token().await?;
    match refusal_of(request_access_pass(&token).await) {
        Err(PassRefusal::SubscriptionRequired) => {}
        settled @ (Ok(_) | Err(PassRefusal::SignedOut | PassRefusal::Unavailable(_))) => {
            return settled;
        }
    }
    match refresh_entitlement(&token).await {
        Ok(true) => {}
        Ok(false) => return Err(PassRefusal::SubscriptionRequired),
        Err(error) => return Err(unavailable(&error)),
    }
    let token = pass_request_token().await?;
    refusal_of(request_access_pass(&token).await)
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct HeldPass {
    pub(super) pass: String,
    pub(super) until: f64,
}

pub(super) type PassFetch = Shared<LocalBoxFuture<'static, Result<String, PassRefusal>>>;

#[derive(Default)]
pub(super) struct PassState {
    pub(super) held: Option<HeldPass>,
    pub(super) failed_at: Option<f64>,
    pub(super) fetching: Option<(PassFetch, f64)>,
    pub(super) generation: u64,
    pub(super) stored_pass_read: bool,
}

thread_local! {
    static ACCESS_PASS_STATE: RefCell<PassState> = RefCell::new(PassState::default());
}

pub(super) fn held_until(rotates_at: f64, now: f64) -> f64 {
    rotates_at.max(now + MIN_PASS_HOLD_MS)
}

pub(super) fn usable_pass(held: Option<&HeldPass>, now: f64) -> Option<&str> {
    held.filter(|held| now < held.until)
        .map(|held| held.pass.as_str())
}

pub(super) fn may_fetch(failed_at: Option<f64>, now: f64) -> bool {
    failed_at.is_none_or(|failed_at| now - failed_at >= PASS_FETCH_BACKOFF_MS)
}

pub(super) enum PassStep {
    Use(String),
    Join(PassFetch, f64),
    Fetch,
    GoWithout,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PassWaiter {
    FirstRead,
    ReadConvexRefused,
}

pub(super) fn pass_wait_left(waiter: PassWaiter, fetch_started_at: f64, now: f64) -> f64 {
    match waiter {
        PassWaiter::FirstRead => (fetch_started_at + PASS_WAIT_MS - now).max(0.0),
        PassWaiter::ReadConvexRefused => REFUSED_READ_PASS_WAIT_MS,
    }
}

pub(super) async fn wait_for_pass(
    waiter: PassWaiter,
    fetch: PassFetch,
    fetch_started_at: f64,
) -> Result<String, PassRefusal> {
    let waited_too_long = || PassRefusal::Unavailable(ACCESS_UNAVAILABLE_MESSAGE.to_owned());
    let left = pass_wait_left(waiter, fetch_started_at, js_sys::Date::now());
    if left <= 0.0 {
        return Err(waited_too_long());
    }
    let timer = sleep(Duration::from_millis(left as u64));
    match futures::future::select(Box::pin(fetch), Box::pin(timer)).await {
        futures::future::Either::Left((pass, _)) => pass,
        futures::future::Either::Right(_) => Err(waited_too_long()),
    }
}

pub(super) async fn current_pass() -> Option<String> {
    let now = js_sys::Date::now();
    let step = ACCESS_PASS_STATE.with_borrow(|state| {
        if let Some(pass) = usable_pass(state.held.as_ref(), now) {
            PassStep::Use(pass.to_owned())
        } else if let Some((fetch, started_at)) = &state.fetching {
            PassStep::Join(fetch.clone(), *started_at)
        } else if may_fetch(state.failed_at, now) {
            PassStep::Fetch
        } else {
            PassStep::GoWithout
        }
    });
    match step {
        PassStep::Use(pass) => Some(pass),
        PassStep::Join(fetch, started_at) => {
            wait_for_pass(PassWaiter::FirstRead, fetch, started_at)
                .await
                .ok()
        }
        PassStep::Fetch => {
            if let Some(pass) = recalled_pass().await {
                return Some(pass);
            }
            let (fetch, started_at) = start_pass_fetch();
            wait_for_pass(PassWaiter::FirstRead, fetch, started_at)
                .await
                .ok()
        }
        PassStep::GoWithout => None,
    }
}

pub(super) fn held_pass_until() -> Option<f64> {
    ACCESS_PASS_STATE.with_borrow(|state| state.held.as_ref().map(|held| held.until))
}

async fn recalled_pass() -> Option<String> {
    let generation = ACCESS_PASS_STATE.with_borrow_mut(|state| {
        let first = !state.stored_pass_read;
        state.stored_pass_read = true;
        first.then_some(state.generation)
    })?;
    let user = crate::auth::clerk_signed_in_user()?;
    let stored = read_store(stored_pass(&user, js_sys::Date::now())).await?;
    let pass = js_text(&stored, "pass")?;
    let until = js_sys::Reflect::get(&stored, &wasm_bindgen::JsValue::from_str("until"))
        .ok()?
        .as_f64()?;
    ACCESS_PASS_STATE.with_borrow_mut(|state| {
        if state.generation != generation {
            return None;
        }
        let held = state.held.get_or_insert(HeldPass { pass, until });
        Some(held.pass.clone())
    })
}

pub(super) async fn renewed_pass(refused: Option<&str>) -> Result<String, PassRefusal> {
    let now = js_sys::Date::now();
    let step = ACCESS_PASS_STATE.with_borrow_mut(|state| {
        if state.held.as_ref().map(|held| held.pass.as_str()) == refused {
            state.held = None;
        }
        if let Some(pass) = usable_pass(state.held.as_ref(), now) {
            PassStep::Use(pass.to_owned())
        } else if let Some((fetch, started_at)) = &state.fetching {
            PassStep::Join(fetch.clone(), *started_at)
        } else {
            PassStep::Fetch
        }
    });
    match step {
        PassStep::Use(pass) => Ok(pass),
        PassStep::Join(fetch, started_at) => {
            wait_for_pass(PassWaiter::ReadConvexRefused, fetch, started_at).await
        }
        PassStep::Fetch | PassStep::GoWithout => {
            let (fetch, started_at) = start_pass_fetch();
            wait_for_pass(PassWaiter::ReadConvexRefused, fetch, started_at).await
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "a pass being fetched is shared by every read that waits for it, so no page owns it"
)]
pub(super) fn start_pass_fetch() -> (PassFetch, f64) {
    let started_at = js_sys::Date::now();
    let generation = ACCESS_PASS_STATE.with_borrow(|state| state.generation);
    let fetch = async move {
        let fetched = fetch_access_pass().await;
        let now = js_sys::Date::now();
        ACCESS_PASS_STATE.with_borrow_mut(|state| {
            if state.generation != generation {
                return Err(PassRefusal::SignedOut);
            }
            state.fetching = None;
            match &fetched {
                Ok(pass) => {
                    let until = held_until(pass.rotates_at as f64, now);
                    state.held = Some(HeldPass {
                        pass: pass.pass.clone(),
                        until,
                    });
                    state.failed_at = None;
                    if let Some(user) = crate::auth::clerk_signed_in_user() {
                        let _ = store_pass(&user, &pass.pass, until);
                    }
                }
                Err(_) => state.failed_at = Some(now),
            }
            fetched.map(|pass| pass.pass)
        })
    }
    .boxed_local()
    .shared();
    ACCESS_PASS_STATE.with_borrow_mut(|state| state.fetching = Some((fetch.clone(), started_at)));
    let running = fetch.clone();
    leptos::task::spawn_local(async move {
        let _ = running.await;
    });
    (fetch, started_at)
}

pub(crate) async fn check_access() -> Result<(), PassRefusal> {
    let now = js_sys::Date::now();
    if ACCESS_PASS_STATE.with_borrow(|state| usable_pass(state.held.as_ref(), now).is_some()) {
        return Ok(());
    }
    if recalled_pass().await.is_some() {
        return Ok(());
    }
    let running = ACCESS_PASS_STATE
        .with_borrow(|state| state.fetching.as_ref().map(|(fetch, _)| fetch.clone()));
    let fetch = match running {
        Some(fetch) => fetch,
        None => start_pass_fetch().0,
    };
    fetch.await.map(|_| ())
}

fn forget_access_pass() {
    ACCESS_PASS_STATE.with_borrow_mut(|state| {
        *state = PassState {
            generation: state.generation + 1,
            ..PassState::default()
        };
    });
}

pub fn forget_kept_for_user(kept: KeptForUser) {
    match kept {
        KeptForUser::AccessPass => forget_access_pass(),
        KeptForUser::PremiumAnswers => forget_premium_answers_kept(),
    }
}
