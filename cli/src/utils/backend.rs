use std::sync::OnceLock;

use anyhow::{Context, Result, anyhow};
pub use meetcal_wire::envelope::NoArgs;
use meetcal_wire::envelope::{AnswerText, Request, TAG_ARGUMENT, TextAnswer, read_value};
use meetcal_wire::query::Body;
pub use meetcal_wire::query::{PremiumAction, Query};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::utils::access::{self, Access, HeldPass, Refusal};
use crate::utils::cache::{self, Cache, Shelf, TaggedAnswer};
use crate::utils::credentials;
use crate::utils::transport::{self, Sending};

mod catalog;
mod pages;
mod wire;

pub(crate) use catalog::{POLL_DEVICE_LOGIN, REVOKE_TOKEN, START_DEVICE_LOGIN};
pub use catalog::{actions, queries};
pub(crate) use pages::{
    CONCURRENT_READS, Page, PagesRead, collect_pages_within, in_order, query_each, unfinished,
};
pub(crate) use wire::FunctionError;
use wire::{FunctionAnswer, answer_value, read_function_value};

pub(crate) const CONVEX_URL: &str = "https://disciplined-hare-790.convex.cloud";

pub(crate) const CONVEX_URL_ENV: &str = "MEETCAL_CONVEX_URL";

static ACCESS: OnceLock<Access> = OnceLock::new();

pub fn set_hosted_access(pass: Option<String>) -> Result<()> {
    ACCESS
        .set(Access::hosted(pass))
        .map_err(|_| anyhow!("Access already initialized"))
}

pub(crate) fn default_access() -> &'static Access {
    ACCESS.get_or_init(|| {
        let access = match credentials::default_path() {
            Some(path) => Access::from_file(path),
            None => Access::anonymous(),
        };
        match cache::default_dir() {
            Some(dir) => access.with_cache(Cache::at(dir)),
            None => access,
        }
    })
}

pub(crate) fn convex_url() -> String {
    std::env::var(CONVEX_URL_ENV)
        .ok()
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| CONVEX_URL.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Endpoint {
    Query,
    Mutation,
    Action,
}

impl Endpoint {
    pub(crate) fn retries(self) -> bool {
        matches!(self, Endpoint::Query)
    }

    fn path(self) -> &'static str {
        match self {
            Endpoint::Query => "api/query",
            Endpoint::Mutation => "api/mutation",
            Endpoint::Action => "api/action",
        }
    }
}

pub(crate) async fn query<T, A>(query: Query<T>, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    query_from(&convex_url(), default_access(), query, args).await
}

pub async fn query_from<T, A>(
    base_url: &str,
    access: &Access,
    query: Query<T>,
    args: &A,
) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    let args = serde_json::to_value(args).with_context(|| {
        format!(
            "Failed to build request for MeetCal query {}",
            query.function
        )
    })?;
    let function = query.function;
    let held = if access::carries_pass(function, &args) {
        Some(access.current_pass(base_url).await)
    } else {
        None
    };
    let shelf = match &held {
        None => Some(Shelf::Public),
        Some(held) => held.pass.is_ok().then_some(Shelf::Premium),
    };
    let shelved = access
        .cache()
        .zip(shelf)
        .filter(|_| query.body == Body::Revalidated)
        .map(|(cache, shelf)| Shelved {
            cache,
            shelf,
            key: cache::answer_key(base_url, function, &args),
        });
    let kept = shelved.as_ref().and_then(Shelved::answer);
    let sent = with_tag(&args, kept.as_ref().map(|kept| kept.etag.as_str()));
    let answer = match held {
        Some(held) => {
            premium_answer(
                base_url,
                access,
                Endpoint::Query,
                function,
                &sent,
                Sending::READ,
                held,
            )
            .await?
        }
        None => {
            call(
                base_url,
                Endpoint::Query,
                function,
                &sent,
                None,
                Sending::READ,
            )
            .await?
        }
    };
    let value = answer_value(function, answer)?;
    let read = match query.body {
        Body::Value => read_value(value),
        Body::JsonText | Body::Revalidated => {
            serde_json::from_str(&answer_text(function, value, kept, shelved.as_ref())?)
        }
    };
    read.with_context(|| format!("Unexpected answer from MeetCal query {function}"))
}

struct Shelved<'a> {
    cache: &'a Cache,
    shelf: Shelf,
    key: String,
}

impl Shelved<'_> {
    fn answer(&self) -> Option<TaggedAnswer> {
        self.cache.answer(self.shelf, &self.key)
    }

    fn keep(&self, answer: &TaggedAnswer) {
        self.cache.keep(self.shelf, &self.key, answer);
    }
}

fn with_tag(args: &Value, etag: Option<&str>) -> Value {
    let mut args = args.clone();
    if let (Some(etag), Some(fields)) = (etag, args.as_object_mut()) {
        fields.insert(TAG_ARGUMENT.to_owned(), Value::from(etag));
    }
    args
}

fn answer_text(
    function: &str,
    value: Value,
    kept: Option<TaggedAnswer>,
    shelved: Option<&Shelved>,
) -> Result<String> {
    let answer: TextAnswer = serde_json::from_value(value)
        .with_context(|| format!("Unexpected answer from MeetCal query {function}"))?;
    let kept_etag = kept.as_ref().map(|kept| kept.etag.as_str());
    match (answer.text(kept_etag), kept) {
        (Some(AnswerText::New { json, etag }), _) => {
            let Some((etag, shelved)) = etag.zip(shelved) else {
                return Ok(json);
            };
            let fresh = TaggedAnswer { etag, json };
            shelved.keep(&fresh);
            Ok(fresh.json)
        }
        (Some(AnswerText::AsKept), Some(kept)) => Ok(kept.json),
        (Some(AnswerText::AsKept) | None, _) => Err(anyhow!(
            "MeetCal query {function} answered without its body"
        )),
    }
}

pub(crate) async fn premium_action<T, A>(action: PremiumAction<T>, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    premium_action_from(&convex_url(), default_access(), action, args).await
}

pub async fn premium_action_from<T, A>(
    base_url: &str,
    access: &Access,
    action: PremiumAction<T>,
    args: &A,
) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    let function = action.function;
    if !access::PREMIUM_ACTIONS.contains(&function) {
        return Err(anyhow!(
            "{function} is not on the CLI's list of premium actions"
        ));
    }
    let args = serde_json::to_value(args)
        .with_context(|| format!("Failed to build request for MeetCal {function}"))?;
    let held = access.current_pass(base_url).await;
    let answer = premium_answer(
        base_url,
        access,
        Endpoint::Action,
        function,
        &args,
        Sending {
            answer_within: action.answer_within,
            ..Sending::READ
        },
        held,
    )
    .await?;
    read_function_value(function, answer_value(function, answer)?)
}

async fn premium_answer(
    base_url: &str,
    access: &Access,
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    sending: Sending,
    held: HeldPass,
) -> Result<FunctionAnswer> {
    if access.requires_pass()
        && let Err(reason) = &held.pass
    {
        return Err(PassRefused(reason.message()).into());
    }
    let pass = held.pass.as_deref().ok();
    let answer = call(
        base_url,
        endpoint,
        function,
        &access::with_pass(args, pass),
        None,
        sending,
    )
    .await?;
    if !access::is_pass_refusal(answer.status()) {
        return Ok(answer);
    }
    if let Refusal::Fail(message) = access::on_refusal(&held.pass) {
        return Err(PassRefused(message).into());
    }
    let renewed = access.renew_pass(base_url, &held).await;
    let fresh = match renewed.pass {
        Ok(fresh) => fresh,
        Err(reason) => return Err(PassRefused(reason.message()).into()),
    };
    let answer = call(
        base_url,
        endpoint,
        function,
        &access::with_pass(args, Some(&fresh)),
        None,
        sending,
    )
    .await?;
    if access::is_pass_refusal(answer.status()) {
        return Err(PassRefused(format!(
            "MeetCal did not accept the access pass for {function}; try again in a minute, or run \
             `meetcal login` again"
        ))
        .into());
    }
    Ok(answer)
}

#[derive(Debug)]
pub struct PassRefused(pub String);

impl std::fmt::Display for PassRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PassRefused {}

impl PassRefused {
    pub fn is(error: &anyhow::Error) -> bool {
        error
            .chain()
            .any(|cause| cause.downcast_ref::<PassRefused>().is_some())
    }
}

pub async fn call_function<T: DeserializeOwned>(
    base_url: &str,
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    token: Option<&str>,
) -> Result<T> {
    let sending = if endpoint.retries() {
        Sending::READ
    } else {
        Sending::ONCE
    };
    let answer = call(base_url, endpoint, function, args, token, sending).await?;
    read_function_value(function, answer_value(function, answer)?)
}

async fn call(
    base_url: &str,
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    token: Option<&str>,
    sending: Sending,
) -> Result<FunctionAnswer> {
    let mut builder = transport::client()?
        .post(format!(
            "{}/{}",
            base_url.trim_end_matches('/'),
            endpoint.path()
        ))
        .json(&Request::new(function, args));
    if let Some(token) = token {
        builder = builder.bearer_auth(token);
    }
    let request = builder
        .build()
        .with_context(|| format!("Failed to build request for MeetCal query {function}"))?;

    let body = transport::send(request, function, sending).await?;
    serde_json::from_slice(&body)
        .with_context(|| format!("Failed to parse MeetCal's answer to {function}"))
}

#[cfg(test)]
mod wire_fixtures;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[tokio::test]
    async fn an_action_that_is_not_on_the_premium_list_is_refused_before_any_request() {
        let unlisted: PremiumAction<Value> =
            PremiumAction::answering_within("results:other", Duration::from_secs(1));
        let error = premium_action_from(
            "http://127.0.0.1:1",
            &Access::anonymous(),
            unlisted,
            &json!({}),
        )
        .await
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "results:other is not on the CLI's list of premium actions"
        );
    }

    #[test]
    fn a_text_answer_without_its_body_is_an_error() {
        let text = |value| answer_text("test:text", value, None, None);
        assert_eq!(text(json!({"json": "[1]", "etag": "x"})).unwrap(), "[1]");
        assert_eq!(
            text(json!({"etag": "x"})).unwrap_err().to_string(),
            "MeetCal query test:text answered without its body"
        );
    }

    #[test]
    fn only_queries_are_resent() {
        assert!(Endpoint::Query.retries());
        assert!(!Endpoint::Action.retries());
        assert!(!Endpoint::Mutation.retries());
    }
}
