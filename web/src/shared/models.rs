use super::format::NO_VALUE;
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AthleteSearchQuery {
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_date: Option<String>,
}

impl AthleteSearchQuery {
    pub(crate) fn suggestions(query: String) -> Self {
        Self {
            query,
            start_date: None,
            end_date: None,
        }
    }

    pub(crate) fn between(query: String, start_date: String, end_date: String) -> Self {
        Self {
            query,
            start_date: Some(start_date),
            end_date: Some(end_date),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct AthleteQuery {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lifter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub membership: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub other: bool,
}

impl AthleteQuery {
    pub(crate) fn names_one_lifter(&self) -> bool {
        self.lifter.is_some() || self.membership.is_some() || self.other
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct MeetQuery {
    pub meet: String,
}

const HOUR_MS: f64 = 60.0 * 60.0 * 1000.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct UpcomingMeetsQuery {
    pub now: f64,
}

impl UpcomingMeetsQuery {
    pub(crate) fn at(now_ms: f64) -> Self {
        Self {
            now: (now_ms / HOUR_MS).floor() * HOUR_MS,
        }
    }

    pub(crate) fn current() -> Self {
        Self::at(js_sys::Date::now())
    }
}

pub(crate) fn attempt(value: f64) -> String {
    if value == 0.0 {
        NO_VALUE.to_owned()
    } else if value < 0.0 {
        format!("{}×", -value)
    } else {
        value.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upcoming_meets_query_rounds_down_to_the_hour() {
        let hour = 3_600_000.0;
        assert_eq!(
            UpcomingMeetsQuery::at(5.0 * hour + 59_999.0).now,
            5.0 * hour
        );
        assert_eq!(UpcomingMeetsQuery::at(5.0 * hour).now, 5.0 * hour);
    }

    #[test]
    fn a_suggestion_query_omits_the_dates_and_a_dated_one_includes_both() {
        let query =
            serde_json::to_value(AthleteSearchQuery::suggestions("Test".to_owned())).unwrap();
        assert_eq!(query, serde_json::json!({"query": "Test"}));
        let dated = AthleteSearchQuery::between(
            "Test".to_owned(),
            "2026-01-01".to_owned(),
            "2026-12-31".to_owned(),
        );
        assert_eq!(
            serde_json::to_value(dated).unwrap(),
            serde_json::json!({"query": "Test", "startDate": "2026-01-01", "endDate": "2026-12-31"})
        );
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn an_attempt_shows_a_dash_a_miss_or_its_weight(value in -500.0_f64..500.0) {
            let shown = attempt(value);
            if value == 0.0 {
                prop_assert_eq!(shown, NO_VALUE);
            } else if value < 0.0 {
                prop_assert_eq!(shown.trim_end_matches('×').parse::<f64>().ok(), Some(-value));
            } else {
                prop_assert_eq!(shown.parse::<f64>().ok(), Some(value));
            }
        }
    }
}
