use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::utils::backend::{self, Endpoint, FunctionError, functions, queries};
use crate::utils::cache::{Cache, StoredPass, held_until};
use crate::utils::credentials::{self, Credentials};
use crate::utils::progress;

pub(crate) const PREMIUM_FUNCTIONS: &[&str] = &[
    "reference:records",
    "reference:recordCategories",
    "reference:standards",
    "reference:qualifyingTotals",
    "reference:qualifyingTotalCategories",
    "reference:intlRankings",
    "reference:nationalRankings",
    "reference:nationalRankingsByYear",
    "reference:wsoList",
    "reference:registrationWsos",
    "reference:wsoAgeGroups",
    "reference:wsoRecords",
    "reference:adaptiveRecords",
    "reference:clubs",
    "reference:clubAthletes",
    "reference:clubMeets",
    "reference:wsoAthletes",
    "reference:clubMeetStats",
    "reference:wsoMeetStats",
    "results:byMeet",
    "results:meetSummaries",
    "results:byNames",
    "results:recent",
    "results:yearBests",
    "results:bests",
    "results:groupMedals",
    "results:athlete",
    "results:search",
    "meets:packageForMeet",
];

pub(crate) const PREMIUM_ACTIONS: &[&str] = &["results:leaderboard", "results:wsoElite"];

pub(crate) const PASS_ARGUMENT: &str = "pass";

const SEARCH_FUNCTION: &str = "results:search";
const SEARCH_DATE_ARGUMENTS: [&str; 2] = ["startDate", "endDate"];

pub const LOGIN_NEEDED: &str = "This command reads MeetCal subscriber data. Run `meetcal login` to sign in \
     (a MeetCal subscription is needed), then try again.";

pub(crate) fn is_premium(function: &str) -> bool {
    PREMIUM_FUNCTIONS.contains(&function)
}

pub(crate) fn carries_pass(function: &str, args: &Value) -> bool {
    is_premium(function)
        && (function != SEARCH_FUNCTION
            || SEARCH_DATE_ARGUMENTS
                .iter()
                .all(|name| args.get(name).is_some_and(|value| !value.is_null())))
}

pub(crate) fn with_pass(args: &Value, pass: Option<&str>) -> Value {
    let mut args = args.clone();
    if let (Some(pass), Some(fields)) = (pass, args.as_object_mut()) {
        fields.insert(PASS_ARGUMENT.to_owned(), Value::from(pass));
    }
    args
}

pub(crate) fn is_pass_refusal(status: Option<u16>) -> bool {
    matches!(status, Some(401 | 403))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NoPass {
    LoggedOut,
    LoginExpired,
    LoginRejected,
    NotSubscribed,
    UnreadableLogin(String),
    Unavailable(String),
}

impl NoPass {
    pub(crate) fn message(&self) -> String {
        match self {
            NoPass::LoggedOut => LOGIN_NEEDED.to_string(),
            NoPass::LoginExpired => {
                "Your MeetCal login has expired. Run `meetcal login` to sign in again.".to_string()
            }
            NoPass::LoginRejected => "MeetCal no longer accepts this computer's login. Run \
                                      `meetcal login` to sign in again."
                .to_string(),
            NoPass::NotSubscribed => "A MeetCal subscription is needed for this command. \
                                      Subscribe in the MeetCal app, then try again."
                .to_string(),
            NoPass::UnreadableLogin(reason) => {
                format!("{reason}. Run `meetcal login` to sign in again.")
            }
            NoPass::Unavailable(reason) => {
                format!("Could not get MeetCal's access pass ({reason}); try again in a minute.")
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    Renew,
    Fail(String),
}

pub(crate) fn on_refusal(pass: &Result<String, NoPass>) -> Refusal {
    match pass {
        Ok(_) | Err(NoPass::Unavailable(_)) => Refusal::Renew,
        Err(reason) => Refusal::Fail(reason.message()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccessPass {
    pub(crate) pass: String,
    #[serde(deserialize_with = "crate::utils::backend::whole_number")]
    pub(crate) rotates_at: i64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Refreshed {
    pub(crate) active: bool,
}

pub(crate) async fn fetch_pass(base_url: &str, token: &str) -> Result<AccessPass, NoPass> {
    match ask_pass(base_url, token).await {
        Err(NoPass::NotSubscribed) if refreshed_active(base_url, token).await => {
            ask_pass(base_url, token).await
        }
        outcome => outcome,
    }
}

async fn refreshed_active(base_url: &str, token: &str) -> bool {
    backend::call_function::<Refreshed>(
        base_url,
        Endpoint::Action,
        functions::REFRESH_ENTITLEMENT,
        &serde_json::json!({}),
        Some(token),
    )
    .await
    .is_ok_and(|refreshed| refreshed.active)
}

async fn ask_pass(base_url: &str, token: &str) -> Result<AccessPass, NoPass> {
    match backend::call_function::<AccessPass>(
        base_url,
        Endpoint::Query,
        queries::ACCESS_PASS.function,
        &serde_json::json!({}),
        Some(token),
    )
    .await
    {
        Ok(answer) => Ok(answer),
        Err(error) => Err(match FunctionError::status_of(&error) {
            Some(401) => NoPass::LoginRejected,
            Some(403) => NoPass::NotSubscribed,
            _ => NoPass::Unavailable(format!("{error:#}")),
        }),
    }
}

#[derive(Debug)]
enum LoginSource {
    Hosted(Option<String>),
    None,
    File(PathBuf),
}

#[derive(Debug, Default)]
struct PassState {
    generation: u64,
    outcome: Option<Result<String, NoPass>>,
}

#[derive(Clone, Debug)]
pub(crate) struct HeldPass {
    pub(crate) pass: Result<String, NoPass>,
    generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kept {
    Usable,
    Refused,
}

#[derive(Debug)]
pub struct Access {
    source: LoginSource,
    cache: Option<Cache>,
    state: Mutex<PassState>,
}

impl Access {
    pub(crate) fn hosted(pass: Option<String>) -> Self {
        Self::with_source(LoginSource::Hosted(pass))
    }

    pub(crate) fn requires_pass(&self) -> bool {
        matches!(self.source, LoginSource::Hosted(_))
    }

    pub fn anonymous() -> Self {
        Self::with_source(LoginSource::None)
    }

    pub fn from_file(path: PathBuf) -> Self {
        Self::with_source(LoginSource::File(path))
    }

    pub fn with_cache(mut self, cache: Cache) -> Self {
        self.cache = Some(cache);
        self
    }

    fn with_source(source: LoginSource) -> Self {
        Self {
            source,
            cache: None,
            state: Mutex::new(PassState::default()),
        }
    }

    pub(crate) fn cache(&self) -> Option<&Cache> {
        self.cache.as_ref()
    }

    pub(crate) async fn current_pass(&self, base_url: &str) -> HeldPass {
        let mut state = self.state.lock().await;
        if state.outcome.is_none() {
            let outcome = self.fetch(base_url, Kept::Usable).await;
            note_login_problem(&outcome);
            state.generation += 1;
            state.outcome = Some(outcome);
        }
        held(&state)
    }

    pub(crate) async fn renew_pass(&self, base_url: &str, refused: &HeldPass) -> HeldPass {
        let mut state = self.state.lock().await;
        if state.generation == refused.generation {
            state.outcome = Some(self.fetch(base_url, Kept::Refused).await);
            state.generation += 1;
        }
        held(&state)
    }

    async fn fetch(&self, base_url: &str, kept: Kept) -> Result<String, NoPass> {
        let login = match &self.source {
            LoginSource::Hosted(pass) => return pass.clone().ok_or(NoPass::NotSubscribed),
            LoginSource::None => return Err(NoPass::LoggedOut),
            LoginSource::File(path) => login_for(credentials::load(path), base_url, now_ms())?,
        };
        let cache = self.cache.as_ref();
        if kept == Kept::Usable
            && let Some(stored) = cache.and_then(Cache::pass)
            && stored.usable(base_url, &login.token_id, now_ms())
        {
            return Ok(stored.pass);
        }
        let fetched = fetch_pass(base_url, &login.token).await;
        if let Some(cache) = cache {
            match &fetched {
                Ok(answer) => cache.keep_pass(&StoredPass {
                    deployment: base_url.to_string(),
                    token_id: login.token_id.clone(),
                    pass: answer.pass.clone(),
                    until: held_until(answer.rotates_at, now_ms()),
                }),
                Err(NoPass::LoginRejected | NoPass::NotSubscribed) => cache.forget_access(),
                Err(
                    NoPass::LoggedOut
                    | NoPass::LoginExpired
                    | NoPass::UnreadableLogin(_)
                    | NoPass::Unavailable(_),
                ) => {}
            }
        }
        fetched.map(|answer| answer.pass)
    }
}

fn held(state: &PassState) -> HeldPass {
    HeldPass {
        pass: state.outcome.clone().unwrap_or(Err(NoPass::LoggedOut)),
        generation: state.generation,
    }
}

pub(crate) fn login_for(
    saved: anyhow::Result<Option<Credentials>>,
    base_url: &str,
    now_ms: i64,
) -> Result<Credentials, NoPass> {
    match saved {
        Err(error) => Err(NoPass::UnreadableLogin(format!("{error:#}"))),
        Ok(None) => Err(NoPass::LoggedOut),
        Ok(Some(login)) if !login.is_for(base_url) => Err(NoPass::LoggedOut),
        Ok(Some(login)) if login.is_expired(now_ms) => Err(NoPass::LoginExpired),
        Ok(Some(login)) => Ok(login),
    }
}

fn note_login_problem(outcome: &Result<String, NoPass>) {
    if let Err(
        reason @ (NoPass::LoginExpired | NoPass::LoginRejected | NoPass::UnreadableLogin(_)),
    ) = outcome
    {
        progress::note(format!("Note: {}", reason.message()));
    }
}

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_premium_functions_match_the_servers_list() {
        assert_eq!(PREMIUM_FUNCTIONS.len(), 29);
        assert!(!is_premium(queries::ACCESS_PASS.function));
        for public in [
            "meets:list",
            "meets:completed",
            "meets:details",
            "meets:schedule",
            "meets:namesPage",
            "meets:attendance",
            "meets:athletes",
            "meets:athletesSessions",
            queries::WRAPPED.function,
        ] {
            assert!(!is_premium(public), "{public}");
        }
        for premium in [
            queries::RECORDS,
            queries::CLUB_ATHLETES,
            queries::MEET_RESULTS,
            queries::BESTS,
            queries::SEARCH,
        ] {
            assert!(is_premium(premium.function), "{}", premium.function);
        }
    }

    #[test]
    fn the_list_is_a_plain_array_literal_the_servers_test_can_read() {
        let source = include_str!("access.rs");
        let start = source
            .find("const PREMIUM_FUNCTIONS: &[&str] = &[")
            .expect("the list's declaration");
        let body = &source[start..];
        let body = &body[body.find("&[\n").unwrap() + 3..body.find("];").unwrap()];
        let names: Vec<&str> = body
            .lines()
            .map(|line| line.trim().trim_end_matches(',').trim_matches('"'))
            .filter(|line| !line.is_empty())
            .collect();
        assert_eq!(names, PREMIUM_FUNCTIONS);
    }

    #[test]
    fn the_premium_actions_are_apart_from_the_queries() {
        assert_eq!(
            PREMIUM_ACTIONS,
            [
                functions::LEADERBOARD.function,
                functions::WSO_ELITE.function
            ]
        );
        for action in PREMIUM_ACTIONS {
            assert!(!is_premium(action), "{action}");
        }
    }

    #[test]
    fn only_a_dated_search_carries_the_pass() {
        let dated = json!({"query": "Smith", "startDate": "2026-01-01", "endDate": "2026-12-31"});
        assert!(carries_pass("results:search", &dated));
        for suggestion in [
            json!({"query": "Smi"}),
            json!({"query": "Smi", "startDate": "2026-01-01"}),
            json!({"query": "Smi", "endDate": "2026-12-31"}),
            json!({"query": "Smi", "startDate": null, "endDate": null}),
        ] {
            assert!(!carries_pass("results:search", &suggestion), "{suggestion}");
        }
        assert!(carries_pass("results:byMeet", &json!({"meet": "M"})));
        assert!(!carries_pass("meets:schedule", &json!({"meet": "M"})));
    }

    #[test]
    fn the_pass_goes_into_the_arguments() {
        let args = json!({"club": "Test Barbell", "cursor": null});
        assert_eq!(
            with_pass(&args, Some("p1")),
            json!({"club": "Test Barbell", "cursor": null, "pass": "p1"})
        );
        assert_eq!(with_pass(&args, None), args);
        assert_eq!(with_pass(&json!({}), Some("p1")), json!({"pass": "p1"}));
    }

    #[test]
    fn only_401_and_403_refuse_the_pass() {
        assert!(is_pass_refusal(Some(401)));
        assert!(is_pass_refusal(Some(403)));
        for status in [None, Some(400), Some(404), Some(429), Some(503)] {
            assert!(!is_pass_refusal(status), "{status:?}");
        }
    }

    #[test]
    fn a_refused_read_renews_only_when_a_new_pass_could_help() {
        assert_eq!(on_refusal(&Ok("p1".to_string())), Refusal::Renew);
        assert_eq!(
            on_refusal(&Err(NoPass::Unavailable("timed out".to_string()))),
            Refusal::Renew
        );
        assert_eq!(
            on_refusal(&Err(NoPass::LoggedOut)),
            Refusal::Fail(LOGIN_NEEDED.to_string())
        );
        for (reason, says) in [
            (NoPass::LoginExpired, "has expired"),
            (NoPass::LoginRejected, "no longer accepts"),
            (NoPass::NotSubscribed, "subscription is needed"),
            (NoPass::UnreadableLogin("bad file".to_string()), "bad file"),
        ] {
            match on_refusal(&Err(reason.clone())) {
                Refusal::Fail(message) => {
                    assert!(message.contains(says), "{reason:?}: {message}");
                    assert!(
                        reason == NoPass::NotSubscribed || message.contains("meetcal login"),
                        "{message}"
                    );
                }
                Refusal::Renew => panic!("{reason:?} renewed"),
            }
        }
    }

    fn saved(expires_at: i64, deployment: &str) -> Credentials {
        Credentials {
            token: "t".to_string(),
            token_id: "tid".to_string(),
            expires_at,
            deployment: deployment.to_string(),
        }
    }

    #[test]
    fn a_login_is_used_only_on_its_deployment_until_it_expires() {
        let base = "https://a.convex.cloud";
        assert_eq!(
            login_for(Ok(Some(saved(2_000, base))), base, 1_000),
            Ok(saved(2_000, base))
        );
        assert_eq!(
            login_for(Ok(Some(saved(2_000, base))), base, 2_000),
            Err(NoPass::LoginExpired)
        );
        assert_eq!(
            login_for(
                Ok(Some(saved(2_000, base))),
                "https://b.convex.cloud",
                1_000
            ),
            Err(NoPass::LoggedOut)
        );
        assert_eq!(login_for(Ok(None), base, 1_000), Err(NoPass::LoggedOut));
        assert!(matches!(
            login_for(Err(anyhow::anyhow!("broken")), base, 1_000),
            Err(NoPass::UnreadableLogin(reason)) if reason == "broken"
        ));
    }

    #[tokio::test]
    async fn anonymous_access_never_has_a_pass() {
        let access = Access::anonymous();
        let held = access.current_pass("http://127.0.0.1:9").await;
        assert_eq!(held.pass, Err(NoPass::LoggedOut));
        let renewed = access.renew_pass("http://127.0.0.1:9", &held).await;
        assert_eq!(renewed.pass, Err(NoPass::LoggedOut));
    }
}
