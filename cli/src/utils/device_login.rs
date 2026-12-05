use std::time::Duration;

use anyhow::{Context, Result, ensure};
use qrcode::{Color, QrCode};
use reqwest::Url;
use serde::Deserialize;

use crate::utils::backend::whole_number;

pub(crate) const MAX_DEVICE_NAME_CHARS: usize = 64;

pub(crate) const MIN_POLL_INTERVAL: Duration = Duration::from_secs(1);

pub(crate) const MAX_POLL_INTERVAL: Duration = Duration::from_secs(60);

pub(crate) const SLOW_DOWN_STEP: Duration = Duration::from_secs(5);

pub(crate) const EXPIRY_GRACE_MS: i64 = 30_000;

pub(crate) const MAX_POLL_FAILURES: u32 = 5;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Started {
    pub(crate) device_code: String,
    pub(crate) user_code: String,
    pub(crate) verification_url: String,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) expires_at: i64,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) interval: i64,
}

impl Started {
    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            !self.device_code.trim().is_empty() && !self.user_code.trim().is_empty(),
            "MeetCal started a login without a code"
        );
        approval_url(&self.verification_url, &self.user_code)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issued {
    pub(crate) token: String,
    pub(crate) token_id: String,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum PollAnswer {
    Pending,
    SlowDown,
    Denied,
    Expired,
    Collected,
    Approved(Issued),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LoginFailure {
    Denied,
    Expired,
    Lost,
    Unreachable(String),
}

impl LoginFailure {
    pub(crate) fn message(&self) -> String {
        match self {
            LoginFailure::Denied => {
                "The login was denied. Run `meetcal login` to try again.".to_string()
            }
            LoginFailure::Expired => "The code expired before it was approved. Run `meetcal \
                                      login` to get a new one."
                .to_string(),
            LoginFailure::Lost => "This login was approved, but its answer was lost on the way. \
                                   Run `meetcal login` again."
                .to_string(),
            LoginFailure::Unreachable(reason) => format!(
                "Lost touch with MeetCal while waiting for approval ({reason}). Run `meetcal \
                 login` to try again."
            ),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Wait(Duration),
    Approved(Issued),
    Failed(LoginFailure),
}

#[derive(Clone, Debug)]
pub(crate) struct Poller {
    interval: Duration,
    deadline_ms: i64,
    failures: u32,
}

impl Poller {
    pub(crate) fn new(started: &Started) -> Self {
        Self {
            interval: Duration::from_secs(started.interval.max(0).unsigned_abs())
                .clamp(MIN_POLL_INTERVAL, MAX_POLL_INTERVAL),
            deadline_ms: started.expires_at.saturating_add(EXPIRY_GRACE_MS),
            failures: 0,
        }
    }

    pub(crate) fn interval(&self) -> Duration {
        self.interval
    }

    pub(crate) fn after(&mut self, answer: Result<PollAnswer, String>, now_ms: i64) -> Step {
        match answer {
            Ok(PollAnswer::Approved(issued)) => return Step::Approved(issued),
            Ok(PollAnswer::Denied) => return Step::Failed(LoginFailure::Denied),
            Ok(PollAnswer::Expired) => return Step::Failed(LoginFailure::Expired),
            Ok(PollAnswer::Collected) => return Step::Failed(LoginFailure::Lost),
            Ok(PollAnswer::Pending) => self.failures = 0,
            Ok(PollAnswer::SlowDown) => {
                self.failures = 0;
                self.interval = (self.interval + SLOW_DOWN_STEP).min(MAX_POLL_INTERVAL);
            }
            Err(reason) => {
                self.failures += 1;
                if self.failures >= MAX_POLL_FAILURES {
                    return Step::Failed(LoginFailure::Unreachable(reason));
                }
            }
        }
        if now_ms >= self.deadline_ms {
            return Step::Failed(LoginFailure::Expired);
        }
        Step::Wait(self.interval)
    }
}

pub(crate) fn device_name(host: Option<&str>, os: &str) -> String {
    let os = match os {
        "macos" => "macOS",
        "linux" => "Linux",
        "windows" => "Windows",
        "freebsd" => "FreeBSD",
        other => other,
    };
    let name = match host.map(str::trim).filter(|host| !host.is_empty()) {
        Some(host) => format!("meetcal CLI on {host} ({os})"),
        None => format!("meetcal CLI ({os})"),
    };
    name.chars().take(MAX_DEVICE_NAME_CHARS).collect::<String>()
}

pub(crate) fn approval_url(verification_url: &str, user_code: &str) -> Result<Url> {
    let mut url = Url::parse(verification_url)
        .with_context(|| format!("MeetCal sent an unusable login link: {verification_url}"))?;
    ensure!(
        matches!(url.scheme(), "https" | "http"),
        "MeetCal sent an unusable login link: {verification_url}"
    );
    url.query_pairs_mut().append_pair("code", user_code);
    Ok(url)
}

const QR_QUIET_ZONE: usize = 2;

pub(crate) fn qr_code(text: &str) -> Result<String> {
    let code = QrCode::new(text.as_bytes()).context("Failed to draw the QR code")?;
    let width = code.width();
    let colors = code.to_colors();
    let size = width + 2 * QR_QUIET_ZONE;
    let dark = |row: usize, column: usize| {
        let inside = |at: usize| (QR_QUIET_ZONE..QR_QUIET_ZONE + width).contains(&at);
        inside(row)
            && inside(column)
            && colors.get((row - QR_QUIET_ZONE) * width + column - QR_QUIET_ZONE)
                == Some(&Color::Dark)
    };
    let mut drawn = String::new();
    for row in (0..size).step_by(2) {
        drawn.push_str("\x1b[30;107m");
        for column in 0..size {
            drawn.push(match (dark(row, column), dark(row + 1, column)) {
                (true, true) => '█',
                (true, false) => '▀',
                (false, true) => '▄',
                (false, false) => ' ',
            });
        }
        drawn.push_str("\x1b[0m\n");
    }
    Ok(drawn)
}

pub(crate) fn host_name() -> Option<String> {
    let non_empty = |name: String| {
        let name = name.trim().to_string();
        (!name.is_empty()).then_some(name)
    };
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .and_then(non_empty)
        .or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .filter(|output| output.status.success())
                .and_then(|output| String::from_utf8(output.stdout).ok())
                .and_then(non_empty)
        })
        .or_else(|| {
            ["HOSTNAME", "COMPUTERNAME"]
                .into_iter()
                .find_map(|name| std::env::var(name).ok().and_then(non_empty))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn started(interval: i64) -> Started {
        Started {
            device_code: "d".repeat(64),
            user_code: "BCDF-GHJK".to_string(),
            verification_url: "https://meetcal.app/link".to_string(),
            expires_at: 600_000,
            interval,
        }
    }

    #[test]
    fn start_answers_parse() {
        let answer: Started = serde_json::from_value(json!({
            "deviceCode": "abc123",
            "userCode": "BCDF-GHJK",
            "verificationUrl": "https://meetcal.app/link",
            "expiresAt": 1_800_000_600_000_i64,
            "interval": 5,
        }))
        .unwrap();
        assert_eq!(answer.device_code, "abc123");
        assert_eq!(answer.user_code, "BCDF-GHJK");
        assert_eq!(answer.expires_at, 1_800_000_600_000);
        assert_eq!(answer.interval, 5);
        answer.validate().unwrap();

        let floats: Started = serde_json::from_value(json!({
            "deviceCode": "abc123",
            "userCode": "BCDF-GHJK",
            "verificationUrl": "https://meetcal.app/link",
            "expiresAt": 1_791_948_423_574.0,
            "interval": 5.0,
        }))
        .unwrap();
        assert_eq!(floats.expires_at, 1_791_948_423_574);
        assert_eq!(floats.interval, 5);
        assert_eq!(Poller::new(&floats).interval(), Duration::from_secs(5));

        for broken in [
            json!({"deviceCode": "abc", "userCode": "BCDF-GHJK", "verificationUrl": "https://x", "expiresAt": 1}),
            json!({"deviceCode": "abc", "userCode": "BCDF-GHJK", "verificationUrl": "https://x", "expiresAt": "soon", "interval": 5}),
        ] {
            assert!(serde_json::from_value::<Started>(broken).is_err());
        }
        let mut blank = started(5);
        blank.user_code = " ".to_string();
        assert!(blank.validate().is_err());
        let mut bad_link = started(5);
        bad_link.verification_url = "javascript:alert(1)".to_string();
        assert!(bad_link.validate().is_err());
    }

    #[test]
    fn poll_answers_parse() {
        let parse = |value| serde_json::from_value::<PollAnswer>(value);
        assert_eq!(
            parse(json!({"status": "pending"})).unwrap(),
            PollAnswer::Pending
        );
        assert_eq!(
            parse(json!({"status": "slow_down"})).unwrap(),
            PollAnswer::SlowDown
        );
        assert_eq!(
            parse(json!({"status": "denied"})).unwrap(),
            PollAnswer::Denied
        );
        assert_eq!(
            parse(json!({"status": "expired"})).unwrap(),
            PollAnswer::Expired
        );
        assert_eq!(
            parse(json!({"status": "collected"})).unwrap(),
            PollAnswer::Collected
        );
        assert_eq!(
            parse(json!({"status": "approved", "token": "jwt", "tokenId": "tid", "expiresAt": 9_000_i64}))
                .unwrap(),
            PollAnswer::Approved(Issued {
                token: "jwt".to_string(),
                token_id: "tid".to_string(),
                expires_at: 9_000,
            })
        );
        assert_eq!(
            parse(json!({"status": "approved", "token": "jwt", "tokenId": "tid", "expiresAt": 1_799_724_241_867.0}))
                .unwrap(),
            PollAnswer::Approved(Issued {
                token: "jwt".to_string(),
                token_id: "tid".to_string(),
                expires_at: 1_799_724_241_867,
            })
        );
        for broken in [
            json!({"status": "approved", "token": "jwt"}),
            json!({"status": "waiting"}),
            json!({}),
        ] {
            assert!(parse(broken.clone()).is_err(), "{broken}");
        }
    }

    #[test]
    fn polling_waits_the_interval_and_slows_down_when_asked() {
        let mut poller = Poller::new(&started(5));
        assert_eq!(poller.interval(), Duration::from_secs(5));
        assert_eq!(
            poller.after(Ok(PollAnswer::Pending), 0),
            Step::Wait(Duration::from_secs(5))
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::SlowDown), 0),
            Step::Wait(Duration::from_secs(10))
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::Pending), 0),
            Step::Wait(Duration::from_secs(10))
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::SlowDown), 0),
            Step::Wait(Duration::from_secs(15))
        );
    }

    #[test]
    fn the_interval_stays_within_bounds() {
        assert_eq!(Poller::new(&started(0)).interval(), MIN_POLL_INTERVAL);
        let mut poller = Poller::new(&started(3600));
        assert_eq!(poller.interval(), MAX_POLL_INTERVAL);
        assert_eq!(
            poller.after(Ok(PollAnswer::SlowDown), 0),
            Step::Wait(MAX_POLL_INTERVAL)
        );
    }

    #[test]
    fn polling_ends_on_approval_denial_or_expiry() {
        let issued = Issued {
            token: "jwt".to_string(),
            token_id: "tid".to_string(),
            expires_at: 1,
        };
        let mut poller = Poller::new(&started(5));
        assert_eq!(
            poller.after(Ok(PollAnswer::Approved(issued.clone())), 0),
            Step::Approved(issued)
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::Denied), 0),
            Step::Failed(LoginFailure::Denied)
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::Expired), 0),
            Step::Failed(LoginFailure::Expired)
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::Collected), 0),
            Step::Failed(LoginFailure::Lost)
        );
        assert_eq!(
            LoginFailure::Lost.message(),
            "This login was approved, but its answer was lost on the way. Run `meetcal login` again."
        );
        let deadline = started(5).expires_at + EXPIRY_GRACE_MS;
        assert_eq!(
            poller.after(Ok(PollAnswer::Pending), deadline - 1),
            Step::Wait(Duration::from_secs(5))
        );
        assert_eq!(
            poller.after(Ok(PollAnswer::Pending), deadline),
            Step::Failed(LoginFailure::Expired)
        );
    }

    #[test]
    fn polling_survives_a_few_failures_in_a_row() {
        let mut poller = Poller::new(&started(5));
        for _ in 1..MAX_POLL_FAILURES {
            assert_eq!(
                poller.after(Err("timed out".to_string()), 0),
                Step::Wait(Duration::from_secs(5))
            );
        }
        assert_eq!(
            poller.after(Ok(PollAnswer::Pending), 0),
            Step::Wait(Duration::from_secs(5))
        );
        for _ in 1..MAX_POLL_FAILURES {
            poller.after(Err("timed out".to_string()), 0);
        }
        assert_eq!(
            poller.after(Err("timed out".to_string()), 0),
            Step::Failed(LoginFailure::Unreachable("timed out".to_string()))
        );
    }

    #[test]
    fn failures_tell_the_user_what_to_do() {
        for failure in [
            LoginFailure::Denied,
            LoginFailure::Expired,
            LoginFailure::Lost,
            LoginFailure::Unreachable("x".to_string()),
        ] {
            assert!(failure.message().contains("meetcal login"), "{failure:?}");
        }
    }

    #[test]
    fn the_device_name_names_the_host_and_os() {
        assert_eq!(
            device_name(Some("studio.local\n"), "macos"),
            "meetcal CLI on studio.local (macOS)"
        );
        assert_eq!(device_name(None, "linux"), "meetcal CLI (Linux)");
        assert_eq!(device_name(Some("  "), "haiku"), "meetcal CLI (haiku)");
        let long = device_name(Some(&"é".repeat(100)), "linux");
        assert_eq!(long.chars().count(), MAX_DEVICE_NAME_CHARS);
        assert!(long.starts_with("meetcal CLI on éé"));
    }

    #[test]
    fn the_approval_url_carries_the_code() {
        assert_eq!(
            approval_url("https://meetcal.app/link", "BCDF-GHJK")
                .unwrap()
                .as_str(),
            "https://meetcal.app/link?code=BCDF-GHJK"
        );
        assert_eq!(
            approval_url("https://dev.meetcal.app/link?from=cli", "A B&C")
                .unwrap()
                .as_str(),
            "https://dev.meetcal.app/link?from=cli&code=A+B%26C"
        );
        assert!(approval_url("not a url", "BCDF-GHJK").is_err());
        assert!(approval_url("file:///etc/passwd", "BCDF-GHJK").is_err());
    }

    #[test]
    fn the_qr_code_is_black_on_white_half_blocks() {
        let url = "https://meetcal.app/link?code=BCDF-GHJK";
        let drawn = qr_code(url).unwrap();
        let width = QrCode::new(url.as_bytes()).unwrap().width();
        let size = width + 2 * QR_QUIET_ZONE;
        let lines: Vec<&str> = drawn.lines().collect();
        assert_eq!(lines.len(), size.div_ceil(2));
        for line in &lines {
            let cells = line
                .strip_prefix("\x1b[30;107m")
                .and_then(|line| line.strip_suffix("\x1b[0m"))
                .expect("each line is coloured and reset");
            assert_eq!(cells.chars().count(), size);
            assert!(cells.chars().all(|cell| " ▀▄█".contains(cell)));
        }
        assert!(lines[0].contains(&" ".repeat(size)));
        assert!(lines[1].contains("  █▀▀▀▀▀█"), "{:?}", lines[1]);
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn the_approval_link_carries_the_code_exactly_once(
            user_code in ".{0,24}",
            query in "[a-z]{0,6}(=[a-z0-9]{0,6})?",
        ) {
            let base = if query.is_empty() {
                "https://meetcal.app/link".to_string()
            } else {
                format!("https://meetcal.app/link?{query}")
            };
            let url = approval_url(&base, &user_code).unwrap();
            let codes: Vec<String> = url
                .query_pairs()
                .filter(|(name, _)| name == "code")
                .map(|(_, value)| value.into_owned())
                .collect();
            let earlier = Url::parse(&base).unwrap().query_pairs().filter(|(name, _)| name == "code").count();
            prop_assert_eq!(codes.last(), Some(&user_code));
            prop_assert_eq!(codes.len(), earlier + 1);
            prop_assert_eq!(url.host_str(), Some("meetcal.app"));
        }

        #[test]
        fn any_login_link_is_used_only_when_it_is_web_address(link in ".{0,40}", user_code in "[A-Z0-9-]{0,12}") {
            if let Ok(url) = approval_url(&link, &user_code) {
                prop_assert!(matches!(url.scheme(), "https" | "http"));
            }
        }

        #[test]
        fn a_device_name_is_capped_and_names_the_cli(host in prop::option::of(".{0,200}"), os in ".{0,20}") {
            let name = device_name(host.as_deref(), &os);
            prop_assert!(name.chars().count() <= MAX_DEVICE_NAME_CHARS);
            prop_assert!(name.starts_with("meetcal CLI"));
        }
    }
}
