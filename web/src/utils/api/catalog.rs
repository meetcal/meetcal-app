use serde_json::Value;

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

pub(crate) mod queries {
    use super::super::ClubMeets;
    use meetcal_wire::query::Query;
    pub(crate) use meetcal_wire::query::queries::*;

    pub(crate) const CLUB_MEETS: Query<ClubMeets> = Query::value("reference:clubMeets");
}

pub(super) fn is_premium(function: &str) -> bool {
    SUBSCRIPTION_FUNCTIONS.contains(&function)
}

pub(super) fn carries_pass(function: &str, args: &Value) -> bool {
    is_premium(function)
        && (function != SEARCH_FUNCTION
            || SEARCH_DATE_ARGUMENTS
                .iter()
                .all(|name| args.get(name).is_some_and(|value| !value.is_null())))
}
