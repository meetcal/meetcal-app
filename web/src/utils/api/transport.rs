use crate::utils::http::{self, Failure, OK, Post, SERVICE_UNAVAILABLE, TOO_MANY_REQUESTS};
use anyhow::{Result, anyhow};
use meetcal_wire::envelope::{FunctionError, Request, Response, read_value};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use serde_json::value::RawValue;
use std::time::Duration;
use wasm_bindgen::JsValue;

pub(super) const PRODUCTION_CONVEX_URL: &str = "https://disciplined-hare-790.convex.cloud";

pub(crate) const MAX_RETRIES: u32 = 2;
pub(super) const DEFAULT_RETRY_DELAY_SECS: u64 = 1;
pub(super) const MIN_RETRY_DELAY_SECS: u64 = 1;
pub(super) const MAX_RETRY_DELAY_SECS: u64 = 10;

pub(super) const FUNCTION_FAILED: u16 = 560;

pub(crate) const RATE_LIMITED_MESSAGE: &str =
    "Too many requests right now; please try again in a moment";
pub(crate) const OVERLOADED_MESSAGE: &str =
    "MeetCal is busy right now; please try again in a moment";

pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) const TIMED_OUT_MESSAGE: &str = "MeetCal took too long to answer; please try again";
pub(crate) const OFFLINE_MESSAGE: &str =
    "You appear to be offline; reconnect and it will load again";
pub(crate) const UNREACHABLE_MESSAGE: &str =
    "MeetCal couldn't be reached; check your connection and try again";
pub(crate) const UNREADABLE_MESSAGE: &str =
    "MeetCal sent an answer this page couldn't read; please try again";

pub(super) fn convex_url() -> &'static str {
    option_env!("MEETCAL_CONVEX_URL")
        .filter(|url| !url.is_empty())
        .unwrap_or(PRODUCTION_CONVEX_URL)
}

pub(super) type QueryResponse = Response<Box<RawValue>>;

pub(super) fn over_the_daily_limit(error: FunctionError) -> anyhow::Error {
    if error.status == Some(TOO_MANY_REQUESTS) {
        anyhow!("{}. Please try again tomorrow.", error.sentence())
    } else {
        error.into()
    }
}

pub(crate) fn is_retryable_status(status: u16) -> bool {
    matches!(status, TOO_MANY_REQUESTS | SERVICE_UNAVAILABLE)
}

pub(crate) fn should_retry(status: u16, retries_so_far: u32) -> bool {
    is_retryable_status(status) && retries_so_far < MAX_RETRIES
}

pub(crate) fn retry_delay(retry_after: Option<&str>) -> Duration {
    let seconds = retry_after
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_RETRY_DELAY_SECS)
        .clamp(MIN_RETRY_DELAY_SECS, MAX_RETRY_DELAY_SECS);
    Duration::from_secs(seconds)
}

pub(crate) fn transport_message(timed_out: bool, offline: bool) -> &'static str {
    if timed_out {
        TIMED_OUT_MESSAGE
    } else if offline {
        OFFLINE_MESSAGE
    } else {
        UNREACHABLE_MESSAGE
    }
}

pub(super) fn user_error(
    function: &str,
    message: &str,
    detail: impl std::fmt::Display,
) -> anyhow::Error {
    leptos::logging::warn!("MeetCal request for {function} failed: {detail}");
    anyhow!(message.to_owned())
}

pub(super) fn is_offline() -> bool {
    web_sys::window().is_some_and(|window| !window.navigator().on_line())
}

pub(super) fn transport_error(function: &str, failure: &Failure) -> anyhow::Error {
    user_error(
        function,
        transport_message(matches!(failure, Failure::TimedOut), is_offline()),
        match failure {
            Failure::TimedOut => "no answer before the timeout",
            Failure::Unreachable(reason) => reason,
        },
    )
}

pub(super) fn exhausted_retries_message(status: u16) -> &'static str {
    if status == TOO_MANY_REQUESTS {
        RATE_LIMITED_MESSAGE
    } else {
        OVERLOADED_MESSAGE
    }
}

pub(super) async fn sleep(duration: Duration) {
    let millis = i32::try_from(duration.as_millis()).unwrap_or(i32::MAX);
    let promise = js_sys::Promise::new(&mut |resolve, _reject| {
        let scheduled = web_sys::window().is_some_and(|window| {
            window
                .set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, millis)
                .is_ok()
        });
        if !scheduled {
            let _ = resolve.call0(&wasm_bindgen::JsValue::UNDEFINED);
        }
    });
    let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
}

pub(super) fn answered<T: DeserializeOwned>(
    function: &str,
    response: QueryResponse,
) -> Result<Result<T, FunctionError>> {
    let value = match response.value() {
        Ok(value) => value,
        Err(error) => return Ok(Err(error)),
    };
    serde_json::from_str::<Value>(value.get())
        .and_then(read_value)
        .map(Ok)
        .map_err(|error| user_error(function, UNREADABLE_MESSAGE, error))
}

pub(super) fn signed_in_answer<T: DeserializeOwned>(
    function: &str,
    response: QueryResponse,
) -> Result<Result<T, FunctionError>> {
    if response.status() == Some(401) {
        return Err(anyhow!(SESSION_MESSAGE));
    }
    answered(function, response)
}

#[expect(
    clippy::disallowed_methods,
    reason = "the one call that needs a signed-in user asks for their token here"
)]
pub(super) async fn signed_in_call<T: DeserializeOwned>(
    endpoint: Endpoint,
    function: &'static str,
    args: impl Serialize,
) -> Result<Result<T, FunctionError>> {
    let token = crate::auth::session_token()
        .await
        .ok_or_else(|| anyhow!(SESSION_MESSAGE))?;
    let args = args_of(function, args)?;
    signed_in_answer(
        function,
        post(endpoint, function, &args, Some(&token)).await?,
    )
}

pub(super) fn args_of(function: &str, args: impl Serialize) -> Result<Value> {
    serde_json::to_value(args).map_err(|error| user_error(function, UNREACHABLE_MESSAGE, error))
}

#[derive(Clone, Copy)]
pub(super) enum Endpoint {
    Query,
    Mutation,
    Action,
}

impl Endpoint {
    pub(super) fn retries(self) -> bool {
        !matches!(self, Endpoint::Mutation)
    }
}

pub(super) async fn post(
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    token: Option<&str>,
) -> Result<QueryResponse> {
    post_within(endpoint, function, args, token, REQUEST_TIMEOUT).await
}

pub(super) async fn post_within(
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    token: Option<&str>,
    timeout: Duration,
) -> Result<QueryResponse> {
    let url = match endpoint {
        Endpoint::Query => format!("{}/api/query", convex_url()),
        Endpoint::Mutation => format!("{}/api/mutation", convex_url()),
        Endpoint::Action => format!("{}/api/action", convex_url()),
    };
    let request = serde_json::to_string(&Request::new(function, args))
        .map_err(|error| user_error(function, UNREACHABLE_MESSAGE, error))?;

    let mut retries = 0;
    let reply = loop {
        let reply = http::post(Post {
            url: &url,
            body: JsValue::from_str(&request),
            content_type: "application/json",
            bearer: token,
            timeout,
        })
        .await
        .map_err(|failure| transport_error(function, &failure))?;

        if endpoint.retries() && should_retry(reply.status, retries) {
            sleep(retry_delay(reply.retry_after.as_deref())).await;
            retries += 1;
            continue;
        }
        if is_retryable_status(reply.status) {
            return Err(anyhow!(exhausted_retries_message(reply.status)));
        }
        if reply.status != OK && reply.status != FUNCTION_FAILED {
            return Err(user_error(
                function,
                &format!("MeetCal could not answer (HTTP {})", reply.status),
                reply.status,
            ));
        }
        break reply;
    };

    serde_json::from_str::<QueryResponse>(&reply.body)
        .map_err(|error| user_error(function, UNREADABLE_MESSAGE, error))
}

pub(crate) const SESSION_MESSAGE: &str =
    "MeetCal couldn't confirm you're signed in; please sign in again";
