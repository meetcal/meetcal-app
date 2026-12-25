use serde_json::Value;
use std::time::Duration;

pub(crate) const SUBSCRIPTION_FUNCTIONS: &[&str] = &[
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

#[cfg(test)]
pub(crate) const SUBSCRIPTION_ACTIONS: &[&str] = &[
    "results:leaderboard",
    "results:groupYears",
    "results:wsoElite",
];

pub(super) const SEARCH_FUNCTION: &str = "results:search";
pub(super) const SEARCH_DATE_ARGUMENTS: [&str; 2] = ["startDate", "endDate"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Body {
    Value,
    JsonText,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Query {
    pub function: &'static str,
    pub(super) body: Body,
    pub(super) revalidates: bool,
}

impl Query {
    pub(crate) fn is_premium(self) -> bool {
        SUBSCRIPTION_FUNCTIONS.contains(&self.function)
    }

    const fn value(function: &'static str) -> Self {
        Self {
            function,
            body: Body::Value,
            revalidates: false,
        }
    }

    const fn tagged(function: &'static str) -> Self {
        Self {
            function,
            body: Body::JsonText,
            revalidates: true,
        }
    }
}

macro_rules! queries {
    ($($kind:ident $name:ident = $function:literal,)+) => {
        pub(crate) mod queries {
            use super::Query;

            $(pub(crate) const $name: Query = Query::$kind($function);)+

            #[cfg(test)]
            pub(crate) const ALL: &[Query] = &[$($name),+];
        }
    };
}

queries! {
    tagged UPCOMING_MEETS = "meets:list",
    tagged COMPLETED_MEETS = "meets:completed",
    tagged MEET_SCHEDULE = "meets:schedule",
    tagged MEET_ATHLETES = "meets:athletes",
    tagged MEET_RESULTS = "results:byMeet",
    value SEARCH = "results:search",
    value ATHLETE = "results:athlete",
    tagged RECORDS = "reference:records",
    tagged RECORD_CATEGORIES = "reference:recordCategories",
    tagged QUALIFYING_TOTAL_CATEGORIES = "reference:qualifyingTotalCategories",
    tagged STANDARDS = "reference:standards",
    tagged QUALIFYING_TOTALS = "reference:qualifyingTotals",
    tagged INTL_RANKINGS = "reference:intlRankings",
    tagged NATIONAL_RANKINGS = "reference:nationalRankings",
    tagged NATIONAL_RANKINGS_BY_YEAR = "reference:nationalRankingsByYear",
    tagged WSO_LIST = "reference:wsoList",
    value REGISTRATION_WSOS = "reference:registrationWsos",
    tagged WSO_RECORDS = "reference:wsoRecords",
    tagged ADAPTIVE_RECORDS = "reference:adaptiveRecords",
    tagged CLUBS = "reference:clubs",
    value CLUB_MEETS = "reference:clubMeets",
    value CLUB_MEET_STATS = "reference:clubMeetStats",
    value WSO_MEET_STATS = "reference:wsoMeetStats",
    value WRAPPED = "results:wrapped",
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct PremiumAction {
    pub function: &'static str,
    pub timeout: Duration,
}

pub(crate) mod actions {
    use super::{Duration, PremiumAction};

    pub(crate) const WSO_ELITE: PremiumAction = PremiumAction {
        function: "results:wsoElite",
        timeout: Duration::from_secs(120),
    };

    #[cfg(test)]
    pub(crate) const ALL: &[PremiumAction] = &[WSO_ELITE];
}

pub(super) fn carries_pass(query: Query, args: &Value) -> bool {
    query.is_premium()
        && (query.function != SEARCH_FUNCTION
            || SEARCH_DATE_ARGUMENTS
                .iter()
                .all(|name| args.get(name).is_some_and(|value| !value.is_null())))
}
