use std::time::Duration;

use meetcal_wire::query::{PremiumAction, Query};

use crate::types::{
    athletes::SeatedAthlete,
    attendance::{Edition, MatchingNames},
    editions::EditionAnswer,
    group::GroupYears,
    leaderboard::LeaderboardAnswer,
    meets::{NamedBests, NamesPage},
};

pub mod queries {
    pub use meetcal_wire::query::queries::*;

    use super::{
        Edition, EditionAnswer, MatchingNames, NamedBests, NamesPage, Query, SeatedAthlete,
    };
    use meetcal_wire::answers::Meet;

    pub(crate) const MEET_DETAILS: Query<Meet> = Query::revalidated("meets:details");
    pub(crate) const MEET_NAMES_PAGE: Query<NamesPage> = Query::value("meets:namesPage");
    pub(crate) const MEET_ATTENDANCE: Query<Vec<Edition>> = Query::text("meets:attendance");
    pub(crate) const MEET_NAMES_MATCHING: Query<MatchingNames> =
        Query::value("meets:namesMatching");
    pub(crate) const MEET_ATHLETES_SESSIONS: Query<Vec<SeatedAthlete>> =
        Query::revalidated("meets:athletesSessions");
    pub(crate) const BESTS: Query<Vec<NamedBests>> = Query::value("results:bests");
    pub(crate) const MEET_SUMMARIES: Query<Vec<EditionAnswer>> =
        Query::value("results:meetSummaries");
    pub(crate) const WSO_AGE_GROUPS: Query<Vec<String>> =
        Query::revalidated("reference:wsoAgeGroups");
}

pub mod actions {
    pub use meetcal_wire::query::actions::*;

    use super::{Duration, GroupYears, LeaderboardAnswer, PremiumAction};

    pub(crate) const LEADERBOARD: PremiumAction<LeaderboardAnswer> =
        PremiumAction::answering_within("results:leaderboard", Duration::from_secs(120));
    pub(crate) const GROUP_YEARS: PremiumAction<GroupYears> =
        PremiumAction::answering_within("results:groupYears", Duration::from_secs(120));
}

pub(crate) const START_DEVICE_LOGIN: &str = "deviceLogin:start";
pub(crate) const POLL_DEVICE_LOGIN: &str = "deviceLogin:poll";
pub(crate) const REVOKE_TOKEN: &str = "apiTokens:revoke";

#[cfg(test)]
mod tests {
    use super::{actions, queries};
    use meetcal_wire::testing::{fixture, takes_a_tag};

    fn declared_here() -> Vec<(&'static str, &'static str)> {
        let source = include_str!("catalog.rs");
        let declared = source.split("#[cfg(test)]").next().unwrap();
        declared
            .split_once("pub(crate) const")
            .unwrap()
            .1
            .split('"')
            .collect::<Vec<_>>()
            .chunks(2)
            .filter_map(|pair| match pair {
                [before, function] => Some((*before, *function)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn only_a_query_whose_convex_function_takes_a_tag_is_revalidated() {
        let queries: Vec<_> = declared_here()
            .into_iter()
            .filter(|(before, _)| before.contains("Query::"))
            .collect();
        assert_eq!(queries.len(), 8);
        for (before, function) in queries {
            assert_eq!(
                before.ends_with("Query::revalidated("),
                takes_a_tag(function),
                "{function}"
            );
        }
    }

    #[test]
    fn a_function_both_clients_read_is_declared_once_in_the_shared_crate() {
        for (_, function) in declared_here() {
            let shared = queries::ALL.iter().any(|(shared, _)| *shared == function);
            assert!(
                !shared && function != actions::WSO_ELITE.function,
                "{function} is declared in meetcal_wire::query already"
            );
        }
    }

    #[test]
    fn every_function_only_the_cli_reads_has_a_recorded_answer_its_test_reads() {
        let tests = include_str!("wire_fixtures.rs");
        let declared = declared_here();
        assert!(declared.iter().any(|(_, name)| *name == "deviceLogin:poll"));
        for (_, function) in declared {
            fixture(function);
            assert!(
                tests.contains(&format!("fixture(\"{function}\")")),
                "no test in wire_fixtures.rs reads {function}'s recorded answer"
            );
        }
    }
}
