use meetcal_wire::testing::fixture;
use serde_json::Value;

use super::{actions, queries};
use crate::types::editions::EditionSummary;
use crate::types::login::{PollAnswer, Started};
use crate::types::meets::MeetName;

#[test]
fn a_meets_details_read_the_servers_answers() {
    let details = fixture("meets:details").read(queries::MEET_DETAILS);
    let federations: Vec<_> = details
        .iter()
        .map(|meet| meet.federation.as_str())
        .collect();
    assert_eq!(federations, ["USAW", ""]);
}

#[test]
fn seated_rosters_read_the_servers_answers() {
    let sessions = fixture("meets:athletesSessions").read(queries::MEET_ATHLETES_SESSIONS);
    let dates: Vec<_> = sessions
        .iter()
        .map(|rows| rows.iter().filter(|entry| entry.date.is_some()).count())
        .collect();
    assert_eq!(dates, [2, 1]);
}

#[test]
fn past_year_bests_read_the_servers_answer() {
    let bests = fixture("results:bests")
        .sometimes_omitting(&["entrants"])
        .read(queries::BESTS);
    let totals: Vec<_> = bests
        .iter()
        .flatten()
        .map(|row| row.bests.best_total)
        .collect();
    assert_eq!(totals, [184.0, 0.0, 0.0]);
}

#[test]
fn wso_age_groups_read_the_servers_answers() {
    let groups = fixture("reference:wsoAgeGroups").read(queries::WSO_AGE_GROUPS);
    assert!(!groups.is_empty() && groups.iter().all(|list| !list.is_empty()));
}

#[test]
fn a_logout_reads_the_servers_answer() {
    let revoked: Vec<Value> = fixture("apiTokens:revoke").read_values();
    assert!(!revoked.is_empty());
}

#[test]
fn group_years_read_the_servers_answer() {
    let answers = fixture("results:groupYears").read_action(actions::GROUP_YEARS);
    let shapes: Vec<_> = answers
        .iter()
        .map(|answer| {
            let gold: Vec<_> = answer
                .years
                .iter()
                .map(|year| (year.year.as_str(), year.medals.map(|won| won.gold)))
                .collect();
            (gold, answer.top_lifters.as_ref().map(Vec::len))
        })
        .collect();
    assert_eq!(
        shapes,
        [
            (vec![("2026", Some(2))], Some(2)),
            (vec![("2026", None)], None),
            (vec![], None)
        ]
    );
}

#[test]
fn edition_summaries_read_the_servers_answer() {
    let answers = fixture("results:meetSummaries").read(queries::MEET_SUMMARIES);
    let editions: Vec<EditionSummary> = answers
        .into_iter()
        .flatten()
        .map(EditionSummary::from)
        .collect();
    let shapes: Vec<_> = editions
        .iter()
        .map(|edition| {
            (
                edition.year.as_str(),
                edition.summary.athletes,
                edition.summary.make_rate,
                edition.summary.best_sinclair[0].is_none(),
                edition.summary.best_sinclair[1].is_some(),
            )
        })
        .collect();
    assert_eq!(
        shapes,
        [
            ("2026", 3, Some(56.25), true, true),
            ("2025", 1, Some(50.0), true, true)
        ]
    );
}

#[test]
fn matching_meet_names_read_the_servers_answer() {
    let answers = fixture("meets:namesMatching").read(queries::MEET_NAMES_MATCHING);
    let counts: Vec<_> = answers
        .iter()
        .map(|answer| (answer.meets.len(), answer.count))
        .collect();
    assert_eq!(counts, [(4, 4), (2, 2), (0, 0)]);
}

#[test]
fn attendance_reads_a_row_for_each_year_the_name_was_used() {
    let answers = fixture("meets:attendance")
        .sometimes_omitting(&["year"])
        .read(queries::MEET_ATTENDANCE);
    let by_year = &answers[1];
    let rows: Vec<_> = by_year
        .iter()
        .map(|row| (row.year.as_deref(), row.lifters, row.registrations))
        .collect();
    assert_eq!(
        rows,
        [
            (Some("2024"), 1, 0),
            (Some("2025"), 1, 0),
            (Some("2026"), 0, 3)
        ]
    );
}

#[test]
fn leaderboards_read_the_servers_answer() {
    let answers = fixture("results:leaderboard").read_action(actions::LEADERBOARD);
    let shapes: Vec<_> = answers
        .iter()
        .map(|answer| {
            let scored = answer.rows.iter().filter(|row| row.sinclair.is_some());
            (
                answer.rows.len(),
                scored.count(),
                answer.federations.as_slice(),
            )
        })
        .collect();
    assert_eq!(
        shapes,
        [
            (3, 3, ["USAW".to_owned()].as_slice()),
            (1, 1, &["USAW".to_owned()]),
            (1, 1, &["BWL".to_owned(), "USAW".to_owned()]),
        ]
    );
}

#[test]
fn pages_of_meet_names_read_the_servers_answer() {
    let pages = fixture("meets:namesPage").read(queries::MEET_NAMES_PAGE);
    let shapes: Vec<_> = pages
        .iter()
        .map(|page| {
            let names: Vec<MeetName> = serde_json::from_str(&page.json).unwrap();
            assert!(names.iter().all(|name| !name.meet.is_empty()));
            (names.len(), page.next.is_some())
        })
        .collect();
    assert_eq!(shapes, [(1, true), (3, false)]);
}

#[test]
fn the_device_login_reads_the_servers_answers() {
    let started: Vec<Started> = fixture("deviceLogin:start").read_values();
    let codes: Vec<_> = started
        .iter()
        .map(|answer| (answer.user_code.as_str(), answer.interval))
        .collect();
    assert_eq!(codes, [("FIXT-CODE", 5)]);
    for answer in started {
        answer.validate().unwrap();
    }
    let polled: Vec<PollAnswer> = fixture("deviceLogin:poll").read_values();
    let statuses: Vec<_> = polled
        .iter()
        .map(|answer| match answer {
            PollAnswer::Pending => "pending",
            PollAnswer::SlowDown => "slow_down",
            PollAnswer::Denied => "denied",
            PollAnswer::Collected => "collected",
            PollAnswer::Expired => "expired",
            PollAnswer::Approved(issued) => issued.token.as_str(),
        })
        .collect();
    assert_eq!(
        statuses,
        [
            "pending",
            "slow_down",
            "denied",
            "collected",
            "expired",
            "fixture-token"
        ]
    );
}
