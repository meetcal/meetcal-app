use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use super::{Body, Query, QueryResponse, functions, queries, read_answer, read_function_value};
use crate::commands::attendance::{Edition, MatchingNames};
use crate::commands::elite::EliteAnswer;
use crate::commands::intl_rankings::Rankings;
use crate::commands::meet_results::{EditionAnswer, EditionSummary};
use crate::commands::nat_ranking_year::NatRankingYear;
use crate::commands::nat_rankings::NatRanking;
use crate::commands::qual_totals::{QualifyingTotal, QualifyingTotalCategory};
use crate::commands::records::RecordCategory;
use crate::commands::standards::Standards;
use crate::types::athletes::Athletes;
use crate::types::club::ClubMeetStats;
use crate::types::group::GroupYears;
use crate::types::lifting_results::{AdaptiveRecord, AthleteAnswer, LiftingResults};
use crate::types::meets::{Meet, NamedBests, ScheduleRow};
use crate::types::records::Record;
use crate::types::wrapped::{SearchResponse, WrappedAnswer};
use crate::types::wso::WSORecord;
use crate::utils::access::{AccessPass, Refreshed};

macro_rules! wire_fixture {
    ($name:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../fixtures/wire/",
            $name,
            ".json"
        ))
    };
}

#[derive(Deserialize)]
struct Fixture {
    function: String,
    encoding: String,
    answers: Vec<Answer>,
}

#[derive(Deserialize)]
struct Answer {
    body: Value,
}

fn as_convex_sends(value: Value) -> Value {
    match value {
        Value::Number(number) => number
            .as_f64()
            .filter(|_| !number.is_f64())
            .map_or(Value::Number(number), Value::from),
        Value::Array(items) => items.into_iter().map(as_convex_sends).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(key, field)| (key, as_convex_sends(field)))
            .collect(),
        other @ (Value::Null | Value::Bool(_) | Value::String(_)) => other,
    }
}

fn answers(function: &str, body: Body, fixture: &str) -> Vec<Value> {
    let fixture: Fixture = serde_json::from_str(fixture).unwrap();
    assert_eq!(fixture.function, function);
    let encoding = match body {
        Body::Value => "value",
        Body::JsonText | Body::Revalidated => "jsonText",
    };
    assert_eq!(fixture.encoding, encoding, "{function}");
    fixture
        .answers
        .into_iter()
        .map(|answer| match body {
            Body::Value => as_convex_sends(answer.body),
            Body::JsonText | Body::Revalidated => {
                json!({ "etag": "\"wire-fixture\"", "json": answer.body.to_string() })
            }
        })
        .collect()
}

fn read<T: DeserializeOwned>(query: Query, fixture: &str) -> Vec<T> {
    answers(query.function, query.body, fixture)
        .into_iter()
        .map(|value| read_answer(query, QueryResponse::Success { value }).unwrap())
        .collect()
}

fn read_function<T: DeserializeOwned>(function: &str, fixture: &str) -> Vec<T> {
    answers(function, Body::Value, fixture)
        .into_iter()
        .map(|value| read_function_value(function, value).unwrap())
        .collect()
}

#[test]
fn meets_read_the_servers_answers() {
    let upcoming: Vec<Vec<Meet>> = read(queries::UPCOMING_MEETS, wire_fixture!("meets.list"));
    let maps: Vec<_> = upcoming
        .iter()
        .flatten()
        .map(|meet| meet.venue_map_pdf_url.is_some())
        .collect();
    assert_eq!(maps, [false, true]);
    let completed: Vec<Vec<Meet>> =
        read(queries::COMPLETED_MEETS, wire_fixture!("meets.completed"));
    assert_eq!(completed.iter().flatten().count(), 1);
    let details: Vec<Meet> = read(queries::MEET_DETAILS, wire_fixture!("meets.details"));
    let federations: Vec<_> = details
        .iter()
        .map(|meet| meet.federation.as_str())
        .collect();
    assert_eq!(federations, ["USAW", ""]);
    let schedule: Vec<Vec<ScheduleRow>> =
        read(queries::MEET_SCHEDULE, wire_fixture!("meets.schedule"));
    assert_eq!(schedule.iter().flatten().count(), 2);
}

#[test]
fn rosters_read_the_servers_answers() {
    let roster: Vec<Vec<Athletes>> = read(queries::MEET_ATHLETES, wire_fixture!("meets.athletes"));
    let seated: Vec<_> = roster
        .iter()
        .flatten()
        .map(|athlete| (athlete.wso.is_some(), athlete.session_number))
        .collect();
    assert_eq!(
        seated,
        [(true, Some(1.0)), (false, Some(2.0)), (false, None)]
    );
    let sessions: Vec<Vec<Athletes>> = read(
        queries::MEET_ATHLETES_SESSIONS,
        wire_fixture!("meets.athletesSessions"),
    );
    let dates: Vec<_> = sessions
        .iter()
        .map(|rows| rows.iter().filter(|athlete| athlete.date.is_some()).count())
        .collect();
    assert_eq!(dates, [2, 1]);
}

#[test]
fn results_read_the_servers_answers() {
    let rows: Vec<Vec<LiftingResults>> =
        read(queries::MEET_RESULTS, wire_fixture!("results.byMeet"));
    assert!(rows.iter().flatten().all(|row| !row.name.is_empty()));
    let bests: Vec<Vec<NamedBests>> = read(queries::BESTS, wire_fixture!("results.bests"));
    let totals: Vec<_> = bests.iter().flatten().map(|row| row.best_total).collect();
    assert_eq!(totals, [184.0, 0.0]);
    let athletes: Vec<AthleteAnswer> = read(queries::ATHLETE, wire_fixture!("results.athlete"));
    let shapes: Vec<_> = athletes
        .iter()
        .map(|answer| match answer {
            AthleteAnswer::Choose { lifters, .. } => (lifters.len(), None),
            AthleteAnswer::Results { lifter, json, prs } => {
                let rows: Vec<LiftingResults> = serde_json::from_str(json).expect("rows");
                (
                    rows.len(),
                    lifter
                        .as_ref()
                        .map(|lifter| (lifter.id.clone(), prs.current.total)),
                )
            }
        })
        .collect();
    assert_eq!(
        shapes,
        [
            (2, None),
            (1, Some(("30003".to_owned(), Some(0)))),
            (1, None),
            (2, Some(("30001".to_owned(), Some(0)))),
            (2, Some(("30001".to_owned(), Some(0)))),
            (0, None),
            (1, Some(("bwl-150".to_owned(), Some(0)))),
            (1, Some(("bwl-150".to_owned(), Some(0)))),
            (0, None),
            (1, None),
        ]
    );
    let searches: Vec<SearchResponse> = read(queries::SEARCH, wire_fixture!("results.search"));
    let suggestions: Vec<_> = searches
        .iter()
        .map(|answer| answer.suggestions.len())
        .collect();
    assert_eq!(suggestions, [0, 2, 2, 0, 0, 0, 1, 1]);
}

#[test]
fn every_kind_of_wrapped_answer_reads_the_servers_answer() {
    let answers: Vec<WrappedAnswer> = read(queries::WRAPPED, wire_fixture!("results.wrapped"));
    let kinds: Vec<_> = answers
        .iter()
        .map(|answer| match answer {
            WrappedAnswer::Athlete { .. } => "athlete",
            WrappedAnswer::Ambiguous { .. } => "ambiguous",
            WrappedAnswer::Narrow => "narrow",
            WrappedAnswer::TooManyResults { .. } => "tooManyResults",
            WrappedAnswer::NoResults { .. } => "none",
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "athlete",
            "ambiguous",
            "athlete",
            "none",
            "tooManyResults",
            "narrow"
        ]
    );
}

#[test]
fn elite_lists_read_the_servers_answer() {
    let answers: Vec<EliteAnswer> = read_function(
        functions::WSO_ELITE.function,
        wire_fixture!("results.wsoElite"),
    );
    let shapes: Vec<_> = answers
        .iter()
        .map(|answer| (answer.members, answer.lists.overall.women.len()))
        .collect();
    assert_eq!(shapes, [(2, 1)]);
}

#[test]
fn reference_tables_read_the_servers_answers() {
    let records: Vec<Vec<Record>> = read(queries::RECORDS, wire_fixture!("reference.records"));
    let totals: Vec<_> = records
        .iter()
        .flatten()
        .map(|row| row.total_record)
        .collect();
    assert_eq!(totals, [250.0, 260.0, 355.0]);
    let standards: Vec<Vec<Standards>> =
        read(queries::STANDARDS, wire_fixture!("reference.standards"));
    let without_b: Vec<_> = standards
        .iter()
        .flatten()
        .map(|row| row.standard_b.is_none())
        .collect();
    assert_eq!(without_b, [false, false, true]);
    let totals: Vec<Vec<QualifyingTotal>> = read(
        queries::QUALIFYING_TOTALS,
        wire_fixture!("reference.qualifyingTotals"),
    );
    let invitations: Vec<_> = totals
        .iter()
        .flatten()
        .map(|row| row.invitation_total)
        .collect();
    assert_eq!(
        invitations,
        [None, None, None, None, Some(289.0), None, Some(289.0)]
    );
    let rankings: Vec<Vec<Rankings>> = read(
        queries::INTL_RANKINGS,
        wire_fixture!("reference.intlRankings"),
    );
    assert_eq!(rankings.iter().flatten().count(), 1);
    let national: Vec<Vec<NatRanking>> = read(
        queries::NATIONAL_RANKINGS,
        wire_fixture!("reference.nationalRankings"),
    );
    assert_eq!(national.iter().flatten().count(), 3);
    let by_year: Vec<Vec<NatRankingYear>> = read(
        queries::NATIONAL_RANKINGS_BY_YEAR,
        wire_fixture!("reference.nationalRankingsByYear"),
    );
    let dates: Vec<_> = by_year
        .iter()
        .flatten()
        .map(|row| row.date.clone())
        .collect();
    assert_eq!(dates, ["2026-03-07", "2026-01-01"]);
    let wso: Vec<Vec<WSORecord>> =
        read(queries::WSO_RECORDS, wire_fixture!("reference.wsoRecords"));
    let lifts: Vec<_> = wso
        .iter()
        .flatten()
        .map(|row| (row.cj_record, row.total_by.is_some()))
        .collect();
    assert_eq!(lifts, [(Some(118.0), true), (None, false)]);
    let adaptive: Vec<Vec<AdaptiveRecord>> = read(
        queries::ADAPTIVE_RECORDS,
        wire_fixture!("reference.adaptiveRecords"),
    );
    assert_eq!(adaptive.iter().flatten().count(), 1);
}

#[test]
fn name_lists_read_the_servers_answers() {
    for (query, fixture) in [
        (queries::CLUBS, wire_fixture!("reference.clubs")),
        (queries::WSO_LIST, wire_fixture!("reference.wsoList")),
        (
            queries::REGISTRATION_WSOS,
            wire_fixture!("reference.registrationWsos"),
        ),
        (
            queries::WSO_AGE_GROUPS,
            wire_fixture!("reference.wsoAgeGroups"),
        ),
    ] {
        let names: Vec<Vec<String>> = read(query, fixture);
        assert!(
            names.iter().all(|list| !list.is_empty()),
            "{}",
            query.function
        );
    }
}

#[test]
fn club_meet_stats_read_the_servers_answer() {
    let stats: Vec<ClubMeetStats> = read(
        queries::CLUB_MEET_STATS,
        wire_fixture!("reference.clubMeetStats"),
    );
    let shapes: Vec<_> = stats
        .iter()
        .map(|stats| (stats.total_athletes, stats.athlete_results.len()))
        .collect();
    assert_eq!(shapes, [(3, 3)]);
}

#[test]
fn wso_meet_stats_read_the_servers_answer() {
    let stats: Vec<ClubMeetStats> = read(
        queries::WSO_MEET_STATS,
        wire_fixture!("reference.wsoMeetStats"),
    );
    let shapes: Vec<_> = stats
        .iter()
        .map(|stats| (stats.total_athletes, stats.athlete_results.len()))
        .collect();
    assert_eq!(shapes, [(2, 2)]);
}

#[test]
fn the_login_calls_read_the_servers_answers() {
    let passes: Vec<AccessPass> = read(queries::ACCESS_PASS, wire_fixture!("accessPass.pass"));
    let passes: Vec<_> = passes.iter().map(|pass| pass.pass.as_str()).collect();
    assert_eq!(passes, ["fixture-pass"]);
    let refreshed: Vec<Refreshed> = read_function(
        functions::REFRESH_ENTITLEMENT,
        wire_fixture!("entitlements.refresh"),
    );
    assert!(refreshed.iter().all(|answer| answer.active));
    let _: Vec<Value> = read_function(functions::REVOKE_TOKEN, wire_fixture!("apiTokens.revoke"));
}

#[test]
fn the_categories_read_the_servers_answers() {
    let records: Vec<Vec<RecordCategory>> = read(
        queries::RECORD_CATEGORIES,
        wire_fixture!("reference.recordCategories"),
    );
    let federations: Vec<_> = records
        .iter()
        .flatten()
        .map(|row| {
            (
                row.record_type.as_str(),
                row.gender.as_str(),
                row.age_category.as_str(),
            )
        })
        .collect();
    assert_eq!(
        federations,
        [
            ("USAW", "Women", "Senior"),
            ("BWL", "Men", "Senior"),
            ("USAW", "Women", "Senior"),
            ("WCH", "Men", "Senior")
        ]
    );
    let totals: Vec<Vec<QualifyingTotalCategory>> = read(
        queries::QUALIFYING_TOTAL_CATEGORIES,
        wire_fixture!("reference.qualifyingTotalCategories"),
    );
    assert!(
        totals
            .iter()
            .flatten()
            .all(|row| !row.event_name.is_empty())
    );
    assert_ne!(totals.iter().flatten().count(), 0);
}

#[test]
fn group_years_read_the_servers_answer() {
    let answers: Vec<GroupYears> = read_function(
        functions::GROUP_YEARS.function,
        wire_fixture!("results.groupYears"),
    );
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
    let answers: Vec<Vec<EditionAnswer>> = read(
        queries::MEET_SUMMARIES,
        wire_fixture!("results.meetSummaries"),
    );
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
    let answers: Vec<MatchingNames> = read(
        queries::MEET_NAMES_MATCHING,
        wire_fixture!("meets.namesMatching"),
    );
    let counts: Vec<_> = answers
        .iter()
        .map(|answer| (answer.meets.len(), answer.count))
        .collect();
    assert_eq!(counts, [(4, 4), (2, 2), (0, 0)]);
}

#[test]
fn attendance_reads_a_row_for_each_year_the_name_was_used() {
    let answers: Vec<Value> = answers(
        queries::MEET_ATTENDANCE.function,
        queries::MEET_ATTENDANCE.body,
        wire_fixture!("meets.attendance"),
    );
    let by_year: Vec<Edition> = read_answer(
        queries::MEET_ATTENDANCE,
        QueryResponse::Success {
            value: answers[1].clone(),
        },
    )
    .unwrap();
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
