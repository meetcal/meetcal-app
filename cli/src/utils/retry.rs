use std::time::Duration;

use reqwest::StatusCode;

pub(crate) const MAX_RETRIES: usize = 2;

pub(crate) const RETRY_BACKOFF: [Duration; MAX_RETRIES] =
    [Duration::from_secs(1), Duration::from_secs(2)];

pub(crate) const MIN_RETRY_AFTER_SECS: u64 = 1;

pub(crate) const MAX_RETRY_AFTER_SECS: u64 = 30;

pub(crate) fn is_retryable(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
    )
}

pub(crate) fn parse_retry_after_secs(value: &str) -> Option<u64> {
    value.trim().parse().ok()
}

pub(crate) fn retry_after_delay(value: &str) -> Option<Duration> {
    parse_retry_after_secs(value)
        .map(|secs| Duration::from_secs(secs.clamp(MIN_RETRY_AFTER_SECS, MAX_RETRY_AFTER_SECS)))
}

pub(crate) fn next_retry_delay(
    status: StatusCode,
    retry_after: Option<&str>,
    retries_done: usize,
) -> Option<Duration> {
    if !is_retryable(status) {
        return None;
    }

    let backoff = *RETRY_BACKOFF.get(retries_done)?;
    Some(retry_after.and_then(retry_after_delay).unwrap_or(backoff))
}

pub(crate) const CONNECT_RETRIES: usize = 1;

pub(crate) const CHECK_CONNECTION: &str = "Check your internet connection and try again.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Unreachable,
    NoAnswer,
    Dropped,
    Stalled,
    Cut,
}

impl Failure {
    fn retries_allowed(self) -> usize {
        match self {
            Failure::Unreachable => CONNECT_RETRIES,
            Failure::NoAnswer => 0,
            Failure::Dropped | Failure::Stalled | Failure::Cut => MAX_RETRIES,
        }
    }

    pub(crate) fn message(self, function: &str) -> String {
        match self {
            Failure::Unreachable => format!("Could not reach MeetCal. {CHECK_CONNECTION}"),
            Failure::NoAnswer => {
                format!("MeetCal did not answer {function} in time. {CHECK_CONNECTION}")
            }
            Failure::Dropped | Failure::Cut => format!(
                "The connection to MeetCal dropped while reading {function}. {CHECK_CONNECTION}"
            ),
            Failure::Stalled => {
                format!("MeetCal's answer to {function} stopped arriving. {CHECK_CONNECTION}")
            }
        }
    }
}

pub(crate) fn next_failure_retry_delay(failure: Failure, retries_done: usize) -> Option<Duration> {
    if retries_done >= failure.retries_allowed() {
        return None;
    }
    RETRY_BACKOFF.get(retries_done).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_stalled_or_cut_read_backs_off_then_stops() {
        for failure in [Failure::Dropped, Failure::Stalled, Failure::Cut] {
            assert_eq!(
                next_failure_retry_delay(failure, 0),
                Some(Duration::from_secs(1))
            );
            assert_eq!(
                next_failure_retry_delay(failure, 1),
                Some(Duration::from_secs(2))
            );
            assert_eq!(next_failure_retry_delay(failure, MAX_RETRIES), None);
        }
    }

    #[test]
    fn an_unreachable_deployment_is_tried_once_more_and_an_unanswered_read_never() {
        assert_eq!(
            next_failure_retry_delay(Failure::Unreachable, 0),
            Some(Duration::from_secs(1))
        );
        assert_eq!(
            next_failure_retry_delay(Failure::Unreachable, CONNECT_RETRIES),
            None
        );
        assert_eq!(next_failure_retry_delay(Failure::NoAnswer, 0), None);
    }

    #[test]
    fn every_network_failure_says_to_check_the_connection() {
        for failure in [
            Failure::Unreachable,
            Failure::NoAnswer,
            Failure::Dropped,
            Failure::Stalled,
            Failure::Cut,
        ] {
            let message = failure.message("reference:records");
            assert!(message.ends_with(CHECK_CONNECTION), "{message}");
            assert!(
                failure == Failure::Unreachable || message.contains("reference:records"),
                "{message}"
            );
        }
        assert_eq!(
            Failure::Unreachable.message("reference:records"),
            "Could not reach MeetCal. Check your internet connection and try again."
        );
    }

    const TOO_MANY: StatusCode = StatusCode::TOO_MANY_REQUESTS;
    const UNAVAILABLE: StatusCode = StatusCode::SERVICE_UNAVAILABLE;

    #[test]
    fn parses_whole_seconds() {
        assert_eq!(parse_retry_after_secs("5"), Some(5));
        assert_eq!(parse_retry_after_secs(" 12 "), Some(12));
        assert_eq!(parse_retry_after_secs("0"), Some(0));
    }

    #[test]
    fn rejects_non_integer_retry_after() {
        assert_eq!(parse_retry_after_secs(""), None);
        assert_eq!(parse_retry_after_secs("-1"), None);
        assert_eq!(parse_retry_after_secs("1.5"), None);
        assert_eq!(parse_retry_after_secs("soon"), None);
        assert_eq!(
            parse_retry_after_secs("Wed, 21 Oct 2026 07:28:00 GMT"),
            None
        );
    }

    #[test]
    fn clamps_retry_after_to_allowed_range() {
        assert_eq!(retry_after_delay("0"), Some(Duration::from_secs(1)));
        assert_eq!(retry_after_delay("1"), Some(Duration::from_secs(1)));
        assert_eq!(retry_after_delay("7"), Some(Duration::from_secs(7)));
        assert_eq!(retry_after_delay("30"), Some(Duration::from_secs(30)));
        assert_eq!(retry_after_delay("31"), Some(Duration::from_secs(30)));
        assert_eq!(retry_after_delay("86400"), Some(Duration::from_secs(30)));
        assert_eq!(retry_after_delay("later"), None);
    }

    #[test]
    fn only_429_and_503_are_retryable() {
        assert!(is_retryable(TOO_MANY));
        assert!(is_retryable(UNAVAILABLE));
        for status in [
            StatusCode::OK,
            StatusCode::BAD_REQUEST,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
            StatusCode::NOT_FOUND,
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::BAD_GATEWAY,
            StatusCode::GATEWAY_TIMEOUT,
        ] {
            assert!(!is_retryable(status), "{status} should not be retried");
        }
    }

    #[test]
    fn honors_retry_after_when_present() {
        assert_eq!(
            next_retry_delay(TOO_MANY, Some("4"), 0),
            Some(Duration::from_secs(4))
        );
        assert_eq!(
            next_retry_delay(UNAVAILABLE, Some("1"), 1),
            Some(Duration::from_secs(1))
        );
        assert_eq!(
            next_retry_delay(TOO_MANY, Some("600"), 0),
            Some(Duration::from_secs(MAX_RETRY_AFTER_SECS))
        );
    }

    #[test]
    fn backs_off_one_then_two_seconds_without_retry_after() {
        assert_eq!(
            next_retry_delay(TOO_MANY, None, 0),
            Some(Duration::from_secs(1))
        );
        assert_eq!(
            next_retry_delay(TOO_MANY, None, 1),
            Some(Duration::from_secs(2))
        );
        assert_eq!(
            next_retry_delay(UNAVAILABLE, Some("not-a-number"), 1),
            Some(Duration::from_secs(2))
        );
    }

    #[test]
    fn stops_after_max_retries() {
        assert_eq!(next_retry_delay(TOO_MANY, Some("1"), MAX_RETRIES), None);
        assert_eq!(next_retry_delay(UNAVAILABLE, None, MAX_RETRIES), None);
        assert_eq!(next_retry_delay(TOO_MANY, None, MAX_RETRIES + 1), None);
    }

    #[test]
    fn does_not_retry_other_errors() {
        assert_eq!(next_retry_delay(StatusCode::NOT_FOUND, Some("1"), 0), None);
        assert_eq!(next_retry_delay(StatusCode::BAD_REQUEST, None, 0), None);
        assert_eq!(
            next_retry_delay(StatusCode::INTERNAL_SERVER_ERROR, None, 0),
            None
        );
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
        fn a_retry_after_header_never_waits_beyond_the_limit(
            header in prop_oneof![any::<u64>().prop_map(|seconds| seconds.to_string()), ".{0,16}"],
            status in 100_u16..600,
            retries_done in 0_usize..5,
        ) {
            let status = StatusCode::from_u16(status).unwrap();
            if let Some(delay) = next_retry_delay(status, Some(&header), retries_done) {
                prop_assert!(is_retryable(status));
                prop_assert!(retries_done < MAX_RETRIES);
                prop_assert!(delay >= Duration::from_secs(MIN_RETRY_AFTER_SECS));
                prop_assert!(
                    delay <= Duration::from_secs(MAX_RETRY_AFTER_SECS).max(RETRY_BACKOFF[MAX_RETRIES - 1])
                );
            }
            if let Ok(seconds) = header.trim().parse::<u64>() {
                prop_assert_eq!(parse_retry_after_secs(&header), Some(seconds));
                prop_assert_eq!(
                    retry_after_delay(&header),
                    Some(Duration::from_secs(seconds.clamp(MIN_RETRY_AFTER_SECS, MAX_RETRY_AFTER_SECS)))
                );
            }
        }
    }
}
