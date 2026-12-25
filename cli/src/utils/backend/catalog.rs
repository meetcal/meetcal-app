use std::time::Duration;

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
    pub(super) const fn value(function: &'static str) -> Self {
        Self {
            function,
            body: Body::Value,
        }
    }

    pub(super) const fn text(function: &'static str) -> Self {
        Self {
            function,
            body: Body::JsonText,
        }
    }

    pub(super) const fn revalidated(function: &'static str) -> Self {
        Self {
            function,
            body: Body::Revalidated,
        }
    }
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
    pub(crate) const BESTS: Query = Query::value("results:bests");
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
    pub const CLUB_MEET_STATS: Query = Query::value("reference:clubMeetStats");
    pub(crate) const WSO_MEET_STATS: Query = Query::value("reference:wsoMeetStats");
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
    pub(crate) const GROUP_YEARS: PremiumAction = PremiumAction {
        function: "results:groupYears",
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

#[cfg(test)]
mod tests {
    use crate::utils::cache;

    fn declared_queries(body: &str) -> Vec<&'static str> {
        let source = include_str!("catalog.rs");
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
}
