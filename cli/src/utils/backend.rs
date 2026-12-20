use std::sync::OnceLock;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::task::JoinSet;

use crate::utils::access::{self, Access, HeldPass, Refusal};
use crate::utils::cache::{self, Cache, Shelf, TaggedAnswer};
use crate::utils::credentials;
use crate::utils::transport::{self, Sending};

pub(crate) const CONVEX_URL: &str = "https://disciplined-hare-790.convex.cloud";

pub(crate) const CONVEX_URL_ENV: &str = "MEETCAL_CONVEX_URL";

pub const USER_AGENT: &str = concat!("meetcal-cli/", env!("CARGO_PKG_VERSION"));

pub(crate) const MAX_PAGES: usize = 100;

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
pub(crate) enum Body {
    Value,
    JsonText,
    Revalidated,
}

#[derive(Clone, Copy, Debug)]
pub struct Query {
    pub(crate) function: &'static str,
    pub(crate) body: Body,
}

impl Query {
    const fn value(function: &'static str) -> Self {
        Self {
            function,
            body: Body::Value,
        }
    }

    const fn text(function: &'static str) -> Self {
        Self {
            function,
            body: Body::JsonText,
        }
    }

    const fn revalidated(function: &'static str) -> Self {
        Self {
            function,
            body: Body::Revalidated,
        }
    }
}

pub(crate) const HIDDEN_FEDERATIONS: &[&str] = &["BWL", "WCH"];

pub(crate) fn is_hidden_federation(federation: &str) -> bool {
    HIDDEN_FEDERATIONS
        .iter()
        .any(|hidden| federation.trim().eq_ignore_ascii_case(hidden))
}

pub mod queries {
    use super::Query;

    pub(crate) const UPCOMING_MEETS: Query = Query::revalidated("meets:list");
    pub(crate) const COMPLETED_MEETS: Query = Query::revalidated("meets:completed");
    pub(crate) const MEET_DETAILS: Query = Query::revalidated("meets:details");
    pub const MEET_SCHEDULE: Query = Query::revalidated("meets:schedule");
    pub(crate) const MEET_NAMES_PAGE: Query = Query::value("meets:namesPage");
    pub(crate) const MEET_ATTENDANCE: Query = Query::text("meets:attendance");
    pub(crate) const MEET_NAMES_MATCHING: Query = Query::value("meets:namesMatching");
    pub(crate) const MEET_ATHLETES: Query = Query::revalidated("meets:athletes");
    pub(crate) const MEET_ATHLETES_SESSIONS: Query = Query::revalidated("meets:athletesSessions");
    pub(crate) const MEET_RESULTS: Query = Query::revalidated("results:byMeet");
    pub(crate) const RESULTS_BY_NAMES: Query = Query::text("results:byNames");
    pub(crate) const RECENT_RESULTS: Query = Query::text("results:recent");
    pub(crate) const BESTS: Query = Query::value("results:bests");
    pub(crate) const GROUP_MEDALS: Query = Query::value("results:groupMedals");
    pub(crate) const MEET_SUMMARIES: Query = Query::value("results:meetSummaries");
    pub const SEARCH: Query = Query::value("results:search");
    pub(crate) const ATHLETE: Query = Query::value("results:athlete");
    pub(crate) const WRAPPED: Query = Query::value("results:wrapped");
    pub const RECORDS: Query = Query::revalidated("reference:records");
    pub(crate) const RECORD_CATEGORIES: Query = Query::revalidated("reference:recordCategories");
    pub(crate) const STANDARDS: Query = Query::revalidated("reference:standards");
    pub(crate) const QUALIFYING_TOTALS: Query = Query::revalidated("reference:qualifyingTotals");
    pub(crate) const QUALIFYING_TOTAL_CATEGORIES: Query =
        Query::revalidated("reference:qualifyingTotalCategories");
    pub(crate) const INTL_RANKINGS: Query = Query::revalidated("reference:intlRankings");
    pub(crate) const NATIONAL_RANKINGS: Query = Query::revalidated("reference:nationalRankings");
    pub(crate) const NATIONAL_RANKINGS_BY_YEAR: Query =
        Query::revalidated("reference:nationalRankingsByYear");
    pub(crate) const WSO_RECORDS: Query = Query::revalidated("reference:wsoRecords");
    pub(crate) const ADAPTIVE_RECORDS: Query = Query::revalidated("reference:adaptiveRecords");
    pub(crate) const CLUBS: Query = Query::revalidated("reference:clubs");
    pub(crate) const WSO_LIST: Query = Query::revalidated("reference:wsoList");
    pub(crate) const REGISTRATION_WSOS: Query = Query::value("reference:registrationWsos");
    pub(crate) const WSO_AGE_GROUPS: Query = Query::revalidated("reference:wsoAgeGroups");
    pub const CLUB_ATHLETES: Query = Query::value("reference:clubAthletes");
    pub(crate) const CLUB_MEET_STATS: Query = Query::value("reference:clubMeetStats");
    pub(crate) const WSO_MEET_STATS: Query = Query::value("reference:wsoMeetStats");
    pub(crate) const WSO_ATHLETES: Query = Query::value("reference:wsoAthletes");
    pub(crate) const ACCESS_PASS: Query = Query::value("accessPass:pass");
}

#[derive(Clone, Copy, Debug)]
pub struct PremiumAction {
    pub(crate) function: &'static str,
    pub(crate) answer_within: Duration,
}

pub mod functions {
    use super::{Duration, PremiumAction};

    pub const LEADERBOARD: PremiumAction = PremiumAction {
        function: "results:leaderboard",
        answer_within: Duration::from_secs(120),
    };
    pub(crate) const WSO_ELITE: PremiumAction = PremiumAction {
        function: "results:wsoElite",
        answer_within: Duration::from_secs(120),
    };
    pub(crate) const START_DEVICE_LOGIN: &str = "deviceLogin:start";
    pub(crate) const POLL_DEVICE_LOGIN: &str = "deviceLogin:poll";
    pub(crate) const REVOKE_TOKEN: &str = "apiTokens:revoke";
    pub(crate) const REFRESH_ENTITLEMENT: &str = "entitlements:refresh";
}

pub(crate) fn whole_number<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<i64, D::Error> {
    let number = f64::deserialize(deserializer)?;
    let rounded = number.round();
    if !(i64::MIN as f64..i64::MAX as f64).contains(&rounded) {
        return Err(serde::de::Error::custom(format!(
            "{number} is not a whole number"
        )));
    }
    Ok(rounded as i64)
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

#[derive(Debug)]
pub(crate) struct FunctionError {
    pub(crate) function: String,
    pub(crate) status: Option<u16>,
    pub(crate) reason: String,
}

impl std::fmt::Display for FunctionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "MeetCal could not answer {}: {}",
            self.function, self.reason
        )
    }
}

impl std::error::Error for FunctionError {}

impl FunctionError {
    pub(crate) fn status_of(error: &anyhow::Error) -> Option<u16> {
        error
            .chain()
            .find_map(|cause| cause.downcast_ref::<FunctionError>())
            .and_then(|failed| failed.status)
    }
}

#[derive(Serialize)]
struct QueryRequest<'a, A: Serialize + ?Sized> {
    path: &'a str,
    args: &'a A,
    format: &'static str,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum QueryResponse {
    Success {
        value: Value,
    },
    Error {
        #[serde(rename = "errorMessage")]
        error_message: String,
        #[serde(rename = "errorData", default)]
        error_data: Option<Value>,
    },
}

impl QueryResponse {
    fn function_error_status(&self) -> Option<u16> {
        let QueryResponse::Error {
            error_data: Some(data),
            ..
        } = self
        else {
            return None;
        };
        data.get("status")
            .and_then(Value::as_f64)
            .filter(|status| status.fract() == 0.0 && (0.0..=f64::from(u16::MAX)).contains(status))
            .map(|status| status as u16)
    }
}

#[derive(Serialize)]
pub struct NoArgs {}

#[derive(Serialize)]
struct PagedArgs<'a, A: Serialize + ?Sized> {
    #[serde(flatten)]
    args: &'a A,
    cursor: Option<&'a str>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    pub(crate) json: String,
    pub(crate) cursor: String,
    pub(crate) is_done: bool,
}

pub(crate) async fn query<T, A>(query: Query, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    query_from(&convex_url(), default_access(), query, args).await
}

pub async fn query_from<T, A>(base_url: &str, access: &Access, query: Query, args: &A) -> Result<T>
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
    match query.body {
        Body::Revalidated => {
            let text = revalidated_text(function, answer, kept, shelved.as_ref())?;
            serde_json::from_str(&text)
                .with_context(|| format!("Unexpected answer from MeetCal query {function}"))
        }
        Body::Value | Body::JsonText => read_answer(query, answer),
    }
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
        fields.insert(cache::TAG_ARGUMENT.to_owned(), Value::from(etag));
    }
    args
}

#[derive(Deserialize)]
struct RevalidatedAnswer {
    #[serde(default)]
    etag: Option<String>,
    #[serde(default)]
    json: Option<String>,
}

fn revalidated_text(
    function: &str,
    answer: QueryResponse,
    kept: Option<TaggedAnswer>,
    shelved: Option<&Shelved>,
) -> Result<String> {
    let value = answer_value(function, answer)?;
    let answer: RevalidatedAnswer = serde_json::from_value(value)
        .with_context(|| format!("Unexpected answer from MeetCal query {function}"))?;
    match (answer.json, answer.etag, kept) {
        (Some(json), Some(etag), _) => {
            let fresh = TaggedAnswer { etag, json };
            if let Some(shelved) = shelved {
                shelved.keep(&fresh);
            }
            Ok(fresh.json)
        }
        (Some(json), None, _) => Ok(json),
        (None, Some(etag), Some(kept)) if kept.etag == etag => Ok(kept.json),
        (None, _, _) => Err(anyhow!(
            "MeetCal query {function} answered without its body"
        )),
    }
}

pub(crate) async fn premium_action<T, A>(action: PremiumAction, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    premium_action_from(&convex_url(), default_access(), action, args).await
}

pub async fn premium_action_from<T, A>(
    base_url: &str,
    access: &Access,
    action: PremiumAction,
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
) -> Result<QueryResponse> {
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
    if !access::is_pass_refusal(answer.function_error_status()) {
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
    if access::is_pass_refusal(answer.function_error_status()) {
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

fn read_function_value<T: DeserializeOwned>(function: &str, value: Value) -> Result<T> {
    serde_json::from_value(whole_numbers_as_integers(value))
        .with_context(|| format!("Unexpected answer from MeetCal {function}"))
}

async fn call(
    base_url: &str,
    endpoint: Endpoint,
    function: &str,
    args: &Value,
    token: Option<&str>,
    sending: Sending,
) -> Result<QueryResponse> {
    let mut builder = transport::client()?
        .post(format!(
            "{}/{}",
            base_url.trim_end_matches('/'),
            endpoint.path()
        ))
        .json(&QueryRequest {
            path: function,
            args,
            format: "json",
        });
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

pub(crate) async fn query_all_pages<T, A>(query: Query, args: &A) -> Result<Vec<T>>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    query_all_pages_from(&convex_url(), default_access(), query, args).await
}

pub async fn query_all_pages_from<T, A>(
    base_url: &str,
    access: &Access,
    query: Query,
    args: &A,
) -> Result<Vec<T>>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    collect_pages(query.function, |cursor| async move {
        let args = PagedArgs {
            args,
            cursor: cursor.as_deref(),
        };
        query_from::<Page, _>(base_url, access, query, &args).await
    })
    .await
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

pub(crate) async fn collect_pages<T, F, Fut>(function: &str, fetch: F) -> Result<Vec<T>>
where
    T: DeserializeOwned,
    F: FnMut(Option<String>) -> Fut,
    Fut: Future<Output = Result<Page>>,
{
    match collect_pages_within(function, MAX_PAGES, fetch).await? {
        PagesRead::All(rows) => Ok(rows),
        PagesRead::CutShort(_) => Err(unfinished(function, MAX_PAGES)),
    }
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

fn whole_numbers_as_integers(value: Value) -> Value {
    match value {
        Value::Number(number) => match number.as_f64() {
            Some(float)
                if number.is_f64()
                    && float.fract() == 0.0
                    && (i64::MIN as f64..i64::MAX as f64).contains(&float) =>
            {
                Value::from(float as i64)
            }
            _ => Value::Number(number),
        },
        Value::Array(items) => items.into_iter().map(whole_numbers_as_integers).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(key, field)| (key, whole_numbers_as_integers(field)))
            .collect(),
        other @ (Value::Null | Value::Bool(_) | Value::String(_)) => other,
    }
}

fn answer_value(function: &str, answer: QueryResponse) -> Result<Value> {
    let status = answer.function_error_status();
    match answer {
        QueryResponse::Success { value } => Ok(value),
        QueryResponse::Error {
            error_message,
            error_data,
        } => {
            let reason = error_data
                .as_ref()
                .and_then(|data| data.get("error"))
                .and_then(Value::as_str)
                .unwrap_or(&error_message)
                .to_string();
            Err(FunctionError {
                function: function.to_string(),
                status,
                reason,
            }
            .into())
        }
    }
}

fn read_answer<T: DeserializeOwned>(query: Query, answer: QueryResponse) -> Result<T> {
    let value = answer_value(query.function, answer)?;
    match query.body {
        Body::Value => serde_json::from_value(whole_numbers_as_integers(value))
            .with_context(|| format!("Unexpected answer from MeetCal query {}", query.function)),
        Body::JsonText | Body::Revalidated => {
            let text = value.get("json").and_then(Value::as_str).ok_or_else(|| {
                anyhow!("MeetCal query {} answered without its body", query.function)
            })?;
            serde_json::from_str(text)
                .with_context(|| format!("Unexpected answer from MeetCal query {}", query.function))
        }
    }
}

#[cfg(test)]
mod wire_fixtures;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn answer(value: Value) -> QueryResponse {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn user_agent_names_the_cli_and_version() {
        assert_eq!(
            USER_AGENT,
            format!("meetcal-cli/{}", env!("CARGO_PKG_VERSION"))
        );
    }

    fn declared_queries(body: &str) -> Vec<&'static str> {
        let source = include_str!("backend.rs");
        let tests = source.find("#[cfg(test)]").unwrap_or(source.len());
        let marker = format!("Query::{body}(\"");
        source[..tests]
            .match_indices(&marker)
            .map(|(at, _)| {
                let name = &source[at + marker.len()..];
                &name[..name.find('"').unwrap()]
            })
            .collect()
    }

    fn convex_args(function: &str) -> String {
        let (module, name) = function.split_once(':').unwrap();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../convex")
            .join(format!("{module}.ts"));
        let source = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("{function}: {}: {error}", path.display()));
        let start = source
            .find(&format!("export const {name} = "))
            .unwrap_or_else(|| panic!("{function} is not exported by {}", path.display()));
        let definition = &source[start..];
        let args = definition
            .find("args:")
            .unwrap_or_else(|| panic!("{function} declares no args"));
        let handler = definition
            .find("handler:")
            .unwrap_or_else(|| panic!("{function} declares no handler"));
        definition[args..handler].to_string()
    }

    #[test]
    fn every_revalidated_query_takes_a_tag_on_the_server() {
        let revalidated = declared_queries("revalidated");
        assert!(revalidated.contains(&"results:byMeet"), "{revalidated:?}");
        for function in revalidated {
            assert!(
                convex_args(function).contains(cache::TAG_ARGUMENT),
                "{function} is Query::revalidated, but its Convex args take no {}",
                cache::TAG_ARGUMENT
            );
        }
    }

    #[test]
    fn every_query_that_takes_a_tag_is_revalidated() {
        for body in ["text", "value"] {
            for function in declared_queries(body) {
                assert!(
                    !convex_args(function).contains(cache::TAG_ARGUMENT),
                    "{function} takes {} on the server: declare it Query::revalidated",
                    cache::TAG_ARGUMENT
                );
            }
        }
    }

    #[test]
    fn value_answers_are_the_body() {
        let rows: Vec<String> = read_answer(
            Query::value("test:value"),
            answer(json!({"status": "success", "value": ["a", "b"], "logLines": []})),
        )
        .unwrap();
        assert_eq!(rows, ["a", "b"]);
    }

    #[test]
    fn whole_numbers_in_value_answers_fit_integer_fields() {
        #[derive(Deserialize)]
        struct Stats {
            gold_medals: u64,
            total_weight_lifted: f64,
            snatch_make_rate: i64,
        }
        let stats: Stats = read_answer(
            Query::value("reference:clubMeetStats"),
            answer(json!({"status": "success", "value": {
                "gold_medals": 3.0, "total_weight_lifted": 74.5, "snatch_make_rate": 67.0
            }})),
        )
        .unwrap();
        assert_eq!(stats.gold_medals, 3);
        assert_eq!(stats.total_weight_lifted, 74.5);
        assert_eq!(stats.snatch_make_rate, 67);
    }

    #[test]
    fn text_answers_carry_the_body_as_json_text() {
        for value in [
            json!({"json": "[1,2]"}),
            json!({"etag": "\"x\"", "json": "[1,2]"}),
        ] {
            let rows: Vec<u32> = read_answer(
                Query::text("test:text"),
                answer(json!({"status": "success", "value": value})),
            )
            .unwrap();
            assert_eq!(rows, [1, 2]);
        }
    }

    #[test]
    fn a_text_answer_without_its_body_is_an_error() {
        let error = read_answer::<Vec<u32>>(
            Query::text("test:text"),
            answer(json!({"status": "success", "value": {"etag": "\"x\""}})),
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "MeetCal query test:text answered without its body"
        );
    }

    fn page(rows: &[u32], cursor: &str, is_done: bool) -> Page {
        Page {
            json: serde_json::to_string(rows).unwrap(),
            cursor: cursor.to_string(),
            is_done,
        }
    }

    #[test]
    fn paged_requests_add_the_cursor_to_the_arguments() {
        let args = json!({ "club": "Test Barbell" });
        let first = PagedArgs {
            args: &args,
            cursor: None,
        };
        let later = PagedArgs {
            args: &args,
            cursor: Some("c1"),
        };
        assert_eq!(
            serde_json::to_value(first).unwrap(),
            json!({"club": "Test Barbell", "cursor": null})
        );
        assert_eq!(
            serde_json::to_value(later).unwrap(),
            json!({"club": "Test Barbell", "cursor": "c1"})
        );
    }

    #[test]
    fn a_page_is_a_value_answer_carrying_its_rows_as_json_text() {
        let page: Page = read_answer(
            queries::CLUB_ATHLETES,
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
                queries::WSO_ATHLETES,
                answer(json!({"status": "success", "value": value})),
            )
            .unwrap_err();
            assert_eq!(
                error.to_string(),
                "Unexpected answer from MeetCal query reference:wsoAthletes"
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
        let rows: Vec<u32> = collect_pages("test:paged", |cursor| {
            cursors.push(cursor);
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert_eq!(rows, [3, 2, 1]);
        assert_eq!(
            cursors,
            [None, Some("c1".to_string()), Some("c2".to_string())]
        );
    }

    #[tokio::test]
    async fn paging_stops_at_the_page_limit() {
        let mut calls = 0;
        let error = collect_pages::<u32, _, _>("test:paged", |_| {
            calls += 1;
            let next = page(&[calls], &format!("c{calls}"), false);
            async move { Ok(next) }
        })
        .await
        .unwrap_err();
        assert_eq!(calls as usize, MAX_PAGES);
        assert_eq!(
            error.to_string(),
            format!("MeetCal query test:paged did not finish within {MAX_PAGES} pages")
        );

        let mut calls = 0;
        let rows: Vec<u32> = collect_pages("test:paged", |_| {
            calls += 1;
            let next = page(&[calls], "c", calls as usize == MAX_PAGES);
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert_eq!(rows.len(), MAX_PAGES);
    }

    #[tokio::test]
    async fn an_action_that_is_not_on_the_premium_list_is_refused_before_any_request() {
        let unlisted = PremiumAction {
            function: "results:other",
            answer_within: Duration::from_secs(1),
        };
        let error = premium_action_from::<serde_json::Value, _>(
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
        let error = collect_pages::<u32, _, _>("test:paged", |_| {
            let next = pages.next().expect("no more pages");
            async move { Ok(next) }
        })
        .await
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "Unexpected answer from MeetCal query test:paged"
        );

        let mut calls = 0;
        let error = collect_pages::<u32, _, _>("test:paged", |_| {
            calls += 1;
            let result = if calls == 1 {
                Ok(page(&[1], "c1", false))
            } else {
                Err(anyhow!("MeetCal could not answer test:paged: boom"))
            };
            async move { result }
        })
        .await
        .unwrap_err();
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

    #[test]
    fn function_errors_explain_themselves() {
        let error = read_answer::<Value>(
            Query::value("reference:nationalRankingsByYear"),
            answer(json!({
                "status": "error",
                "errorMessage": "Server Error",
                "errorData": {"status": 400, "error": "year must be a four-digit year"}
            })),
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "MeetCal could not answer reference:nationalRankingsByYear: year must be a four-digit year"
        );
    }

    #[test]
    fn function_errors_carry_their_status() {
        let failed = |data: Value| {
            answer(json!({"status": "error", "errorMessage": "Server Error", "errorData": data}))
        };
        for (data, status) in [
            (
                json!({"status": 401, "error": "access pass required"}),
                Some(401),
            ),
            (
                json!({"status": 403.0, "error": "access pass expired"}),
                Some(403),
            ),
            (json!({"status": "403"}), None),
            (json!({"status": 403.5}), None),
            (json!({"error": "no status"}), None),
        ] {
            let answer = failed(data.clone());
            assert_eq!(answer.function_error_status(), status, "{data}");
            let error = answer_value("test:fn", answer).unwrap_err();
            assert_eq!(FunctionError::status_of(&error), status, "{data}");
        }
        let success = answer(json!({"status": "success", "value": {"status": 403}}));
        assert_eq!(success.function_error_status(), None);
        assert_eq!(
            FunctionError::status_of(&anyhow!("not a function error")),
            None
        );
    }

    #[test]
    fn only_queries_are_resent() {
        assert!(Endpoint::Query.retries());
        assert!(!Endpoint::Action.retries());
        assert!(!Endpoint::Mutation.retries());
    }

    #[test]
    fn whole_numbers_read_integers_and_floats() {
        #[derive(Deserialize)]
        struct Times {
            #[serde(deserialize_with = "whole_number")]
            at: i64,
        }
        for (value, expected) in [
            (json!(5), 5),
            (json!(5.0), 5),
            (json!(1_791_948_423_574_i64), 1_791_948_423_574),
            (json!(1_791_948_423_574.0), 1_791_948_423_574),
            (json!(1_791_948_423_574.4), 1_791_948_423_574),
            (json!(-3.0), -3),
        ] {
            let times: Times = serde_json::from_value(json!({ "at": value })).unwrap();
            assert_eq!(times.at, expected, "{value}");
        }
        for value in [json!("5"), json!(null), json!(1e300)] {
            assert!(
                serde_json::from_value::<Times>(json!({ "at": value })).is_err(),
                "{value}"
            );
        }
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::{fuzz_config, json_value, powers_of_two, same_numbers};
    use proptest::prelude::*;
    use serde_json::json;

    const READ: Query = Query::value("properties:read");
    const READ_TEXT: Query = Query::text("properties:readText");

    fn holds_no_whole_float_an_integer_holds(value: &Value) -> bool {
        match value {
            Value::Number(number) => number.as_f64().is_none_or(|float| {
                !number.is_f64()
                    || float.fract() != 0.0
                    || !(i64::MIN as f64..i64::MAX as f64).contains(&float)
            }),
            Value::Array(items) => items.iter().all(holds_no_whole_float_an_integer_holds),
            Value::Object(fields) => fields.values().all(holds_no_whole_float_an_integer_holds),
            Value::Null | Value::Bool(_) | Value::String(_) => true,
        }
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn whole_floats_become_the_same_integers_and_nothing_else_changes(value in json_value()) {
            let read = whole_numbers_as_integers(value.clone());
            prop_assert!(same_numbers(&value, &read), "{value} read as {read}");
            prop_assert!(holds_no_whole_float_an_integer_holds(&read), "{read}");
            prop_assert_eq!(whole_numbers_as_integers(read.clone()), read);
        }

        #[test]
        fn a_whole_number_field_reads_its_rounded_value_or_refuses_it(
            float in prop_oneof![any::<f64>(), powers_of_two()],
        ) {
            match whole_number(json!(float)) {
                Ok(whole) => prop_assert_eq!(i128::from(whole), float.round() as i128),
                Err(_) => prop_assert!(
                    !float.is_finite() || float.round().abs() >= i64::MAX as f64,
                    "{float} refused"
                ),
            }
        }

        #[test]
        fn any_answer_either_reads_or_fails_without_panicking(
            envelope in json_value(),
            value in json_value(),
            message in ".{0,40}",
            data in json_value(),
        ) {
            if let Ok(answer) = serde_json::from_value::<QueryResponse>(envelope) {
                let _ = read_answer::<Value>(READ, answer);
            }
            let success = || answer(json!({ "status": "success", "value": value }));
            prop_assert_eq!(
                read_answer::<Value>(READ, success()).unwrap(),
                whole_numbers_as_integers(value.clone())
            );
            let text = answer(json!({ "status": "success", "value": { "json": value.to_string() } }));
            prop_assert_eq!(
                read_answer::<Value>(READ_TEXT, text).unwrap(),
                serde_json::from_str::<Value>(&value.to_string()).unwrap()
            );
            let without_body = answer(json!({ "status": "success", "value": value }));
            if value.get("json").and_then(Value::as_str).is_none() {
                prop_assert!(read_answer::<Value>(READ_TEXT, without_body).is_err());
            }
            let failed = answer(json!({
                "status": "error",
                "errorMessage": message,
                "errorData": data,
            }));
            let expected_status = data
                .get("status")
                .and_then(Value::as_f64)
                .filter(|status| status.fract() == 0.0 && (0.0..=65_535.0).contains(status))
                .map(|status| status as u16);
            let error = read_answer::<Value>(READ, failed).unwrap_err();
            prop_assert_eq!(FunctionError::status_of(&error), expected_status);
            let reason = data.get("error").and_then(Value::as_str).unwrap_or(&message);
            prop_assert!(error.to_string().ends_with(reason), "{error}");
        }

        #[test]
        fn a_page_reads_back_the_rows_it_carries(
            rows in prop::collection::vec(any::<u32>(), 0..20),
            cursor in ".{0,20}",
            is_done in any::<bool>(),
        ) {
            let page: Page = serde_json::from_value(json!({
                "json": serde_json::to_string(&rows).unwrap(),
                "cursor": cursor,
                "isDone": is_done,
            }))
            .unwrap();
            prop_assert_eq!(serde_json::from_str::<Vec<u32>>(&page.json).unwrap(), rows);
            prop_assert_eq!(page.cursor, cursor);
            prop_assert_eq!(page.is_done, is_done);
        }
    }

    fn answer(value: Value) -> QueryResponse {
        serde_json::from_value(value).unwrap()
    }
}
