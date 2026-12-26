use anyhow::{Result, anyhow, bail};
use clap::Parser;
use serde_json::json;

use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::format::{NO_VALUE, capitalized};
use crate::utils::groups::Group;
use crate::utils::names::{NameKind, clubs, not_found, not_found_message};
use crate::utils::output::{self, Report, Rows, column};
use meetcal_wire::answers::Athlete;
use meetcal_wire::answers::MeetStats;
use meetcal_wire::names::fold;

#[derive(Parser)]
#[command(
    name = "club-results",
    after_help = r#"Examples:
  meetcal club-results --club "Jacksonville Weightlifting" --meet "2026 Florida State Championships (WSO Championships)""#
)]
#[command(about = "Analyze club performance stats for a meet")]
pub struct ClubResultsArgs {
    #[arg(help = "Club name")]
    #[arg(long, short = 'c', value_parser = crate::utils::filters::parse_name)]
    pub club: String,

    #[arg(help = "Meet name")]
    #[arg(long, short = 'm', value_parser = crate::utils::filters::parse_name)]
    pub meet: String,
}

#[derive(Parser)]
#[command(
    name = "wso",
    after_help = r#"Examples:
  meetcal wso "2026 Masters National Championships & National University Championships" --wso Carolina"#
)]
#[command(about = "Get full meet results for a given WSO")]
pub struct WsoResultsArgs {
    #[arg(help = "Meet to search for")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub meet: String,

    #[arg(help = "WSO to search for")]
    #[arg(long, short = 'w', value_parser = crate::utils::filters::parse_name)]
    pub wso: String,
}

pub async fn run_club(args: ClubResultsArgs) -> Result<()> {
    let club = args.club.as_str();
    let meet = args.meet.as_str();
    let stats = get_club_meet_stats(club, meet).await?;
    if let Err(error) = validate_stats(&stats, club, meet) {
        let message = error.to_string();
        let clubs = clubs().await?;
        if !club_known(&clubs, club) {
            bail!(not_found_message(NameKind::Club, club, &clubs, message));
        }
        if meet_has_only_results(meet).await? {
            bail!(results_only_message("club-results", meet));
        }
        return Err(not_found(NameKind::ResultsMeet, meet, message).await);
    }
    output::emit(report(Group::Club(club), meet, &stats));
    Ok(())
}

pub async fn run_wso(args: WsoResultsArgs) -> Result<()> {
    let answer = query(
        queries::WSO_MEET_STATS,
        &json!({ "wso": args.wso, "meet": args.meet }),
    )
    .await?;
    let stats = &answer.stats;
    if stats.total_athletes == 0 {
        return Err(nobody_registered(&args.wso, &args.meet).await?);
    }
    output::emit(report(Group::Wso(&args.wso), &args.meet, stats));
    Ok(())
}

async fn nobody_registered(wso: &str, meet: &str) -> Result<anyhow::Error> {
    let roster = query(queries::MEET_ATHLETES, &json!({ "meet": meet })).await?;
    if !roster.is_empty() {
        return Ok(anyhow!(no_athletes_message(&roster, wso, meet)));
    }
    if meet_has_results(meet).await? {
        return Ok(anyhow!(results_only_message("wso", meet)));
    }
    let message = format!("No athletes found for meet \"{meet}\"");
    Ok(not_found(NameKind::Meet, meet, message).await)
}

pub(crate) fn no_athletes_message(roster: &[Athlete], wso: &str, meet: &str) -> String {
    let mut wsos_at_the_meet: Vec<&str> = roster
        .iter()
        .filter_map(|athlete| athlete.wso.as_deref())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect();
    wsos_at_the_meet.sort_by_key(|value| fold(value));
    wsos_at_the_meet.dedup_by(|left, right| fold(left) == fold(right));
    let suffix = if wsos_at_the_meet.is_empty() {
        String::new()
    } else {
        format!(" Available WSOs: {}.", wsos_at_the_meet.join(", "))
    };
    format!("No athletes found for WSO \"{wso}\" in meet \"{meet}\".{suffix}")
}

pub(crate) fn club_known(clubs: &[String], club: &str) -> bool {
    clubs.iter().any(|known| known == club)
}

async fn meet_has_only_results(meet: &str) -> Result<bool> {
    let roster = query(queries::MEET_ATHLETES, &json!({ "meet": meet })).await?;
    Ok(roster.is_empty() && meet_has_results(meet).await?)
}

pub(crate) async fn meet_has_results(meet: &str) -> Result<bool> {
    let rows = query(queries::MEET_RESULTS, &json!({ "meet": meet })).await?;
    Ok(!rows.is_empty())
}

pub(crate) fn results_only_message(command: &str, meet: &str) -> String {
    format!(
        "{command} needs the start list of meet \"{meet}\", and MeetCal has only its results.\n\
         See them with: meetcal meet-results \"{meet}\""
    )
}

pub(crate) async fn get_club_meet_stats(club: &str, meet: &str) -> Result<MeetStats> {
    query(
        queries::CLUB_MEET_STATS,
        &json!({ "club": club, "meet": meet }),
    )
    .await
}

pub(crate) fn validate_stats(stats: &MeetStats, club: &str, meet: &str) -> Result<()> {
    if stats.total_athletes == 0 {
        bail!("No athletes found for club \"{club}\" in meet \"{meet}\"");
    }

    Ok(())
}

#[cfg(test)]
fn render_report(club: &str, meet: &str, stats: &MeetStats) -> String {
    report(Group::Club(club), meet, stats).to_text()
}

pub(crate) fn report(group: Group<'_>, meet: &str, stats: &MeetStats) -> Report {
    let summary = Rows::one(
        [
            column(group.argument(), group.label()),
            column("meet", "Meet"),
            column("athletes", "Athletes"),
            column("results", "Results"),
        ],
        [
            Cell::text(group.name()),
            Cell::text(meet),
            Cell::count(stats.total_athletes),
            Cell::count(stats.athlete_results.len()),
        ],
    );
    let whole_percent = |rate: Option<usize>| match rate {
        Some(rate) => Cell::count(rate).shown_as(format!("{rate}%")),
        None => Cell::percent(None),
    };
    let performance = Rows::one(
        [
            column("total_weight_lifted", "Total Weight Lifted"),
            column("snatch_make_rate", "Snatch Make Rate"),
            column("cj_make_rate", "C&J Make Rate"),
            column("overall_make_rate", "Overall Make Rate"),
            column("total_prs", "Total PRs"),
            column("6_for_6", "6 for 6"),
        ],
        [
            Cell::kilograms(stats.total_weight_lifted),
            whole_percent(stats.snatch_rate()),
            whole_percent(stats.cj_rate()),
            whole_percent(stats.combined_rate()),
            Cell::count(stats.total_prs),
            Cell::count(stats.perfect_6_for_6),
        ],
    );
    let medals = Rows::one(
        [
            column("gold", "Gold"),
            column("silver", "Silver"),
            column("bronze", "Bronze"),
            column("total", "Total"),
        ],
        [
            stats.gold_medals,
            stats.silver_medals,
            stats.bronze_medals,
            stats.gold_medals + stats.silver_medals + stats.bronze_medals,
        ]
        .map(Cell::count),
    );
    let columns = [
        column("athlete", "Athlete"),
        column("class", "Class"),
        column("bw", "BW"),
        column("snatch", "Snatch"),
        column("cj", "C&J"),
        column("total", "Total"),
        column("pr", "PR"),
        column("6_for_6", "6 for 6"),
        column("snatch_medal", "Snatch Medal"),
        column("cj_medal", "C&J Medal"),
        column("total_medal", "Total Medal"),
    ];
    let athletes = stats.athlete_results.iter().map(|result| {
        [
            Cell::text(&result.name),
            Cell::weight_class(&result.weight_class),
            Cell::body_weight(result.body_weight),
            Cell::number(result.snatch_best),
            Cell::number(result.cj_best),
            Cell::number(result.total),
            Cell::yes_no(result.is_pr),
            Cell::yes_no(result.perfect_lifts),
            medal(result.snatch_medal.as_deref()),
            medal(result.cj_medal.as_deref()),
            medal(result.total_medal.as_deref()),
        ]
    });

    Report::new()
        .headed("summary", "PERFORMANCE STATISTICS", summary)
        .headed("results", "RESULTS", performance)
        .headed("medals", "MEDALS", medals)
        .headed_if_any("athletes", "ATHLETE RESULTS", Rows::new(columns, athletes))
}

fn medal(won: Option<&str>) -> Cell {
    won.map_or_else(
        || Cell::missing().shown_as(NO_VALUE),
        |medal| Cell::text(capitalized(medal)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use meetcal_wire::answers::AthleteMeetResult;

    fn athlete_result() -> AthleteMeetResult {
        AthleteMeetResult {
            name: "Jane Doe".to_string(),
            weight_class: "69".into(),
            snatch_best: 82.5,
            cj_best: 105.0,
            total: 187.5,
            body_weight: 68.4,
            snatch_medal: Some("silver".to_string()),
            cj_medal: None,
            total_medal: Some("gold".to_string()),
            is_pr: true,
            perfect_lifts: false,
        }
    }

    fn stats() -> MeetStats {
        MeetStats {
            total_athletes: 2,
            gold_medals: 1,
            silver_medals: 1,
            bronze_medals: 0,
            total_prs: 1,
            perfect_6_for_6: 0,
            total_weight_lifted: 387.5,
            snatch_make_rate: 83,
            cj_make_rate: 67,
            combined_make_rate: 75,
            snatch_attempts: 6,
            cj_attempts: 6,
            athlete_results: vec![athlete_result()],
        }
    }

    #[test]
    fn a_club_is_known_only_as_the_query_was_given_it() {
        let clubs = vec!["Florida".to_string()];
        assert!(club_known(&clubs, "Florida"));
        assert!(!club_known(&clubs, " Florida "));
        assert!(!club_known(&clubs, "florida"));
    }

    #[test]
    fn zero_athletes_returns_contextual_error() {
        let mut empty = stats();
        empty.total_athletes = 0;

        let error = validate_stats(&empty, "Unknown Club", "Test Meet")
            .unwrap_err()
            .to_string();

        assert_eq!(
            error,
            "No athletes found for club \"Unknown Club\" in meet \"Test Meet\""
        );
    }

    #[test]
    fn a_results_only_meet_points_to_meet_results_not_other_meets() {
        let message = results_only_message("club-results", "2025 UMWF World Championships");

        assert!(message.starts_with("club-results needs the start list"));
        assert!(results_only_message("wso", "M").starts_with("wso needs the start list"));
        assert!(message.contains("meetcal meet-results \"2025 UMWF World Championships\""));
        assert!(!message.contains("Did you mean"));
    }

    #[test]
    fn report_renders_summary_rates_medals_and_athlete_details() {
        let report = render_report("Test Club", "Test Meet", &stats());

        assert!(report.contains("Test Club"));
        assert!(report.contains("387.5kg"));
        assert!(report.contains("83%"));
        assert!(report.contains("ATHLETE RESULTS"));
        assert!(report.contains("Jane Doe"));
        assert!(report.contains("Silver"));
        assert!(report.contains("Gold"));
    }

    #[test]
    fn a_lift_nobody_attempted_has_no_make_rate() {
        let mut no_cj = stats();
        no_cj.cj_attempts = 0;
        let json = report(Group::Club("Test Club"), "Test Meet", &no_cj).to_json();
        assert_eq!(json["results"][0]["snatch_make_rate"], 83);
        assert_eq!(json["results"][0]["cj_make_rate"], serde_json::Value::Null);
        assert_eq!(json["results"][0]["overall_make_rate"], 75);
        assert!(render_report("Test Club", "Test Meet", &no_cj).contains("N/A"));
    }

    #[test]
    fn athletes_show_the_class_with_its_unit_and_a_dash_for_an_unrecorded_body_weight() {
        let mut unweighed = stats();
        unweighed.athlete_results[0].body_weight = 0.0;
        unweighed.athlete_results[0].weight_class = "+110".into();
        unweighed.athlete_results.push(athlete_result());
        let json = report(Group::Club("Test Club"), "Test Meet", &unweighed).to_json();
        assert_eq!(json["athletes"][0]["class"], "110+kg");
        assert_eq!(json["athletes"][0]["bw"], serde_json::Value::Null);
        assert_eq!(json["athletes"][1]["class"], "69kg");
        assert_eq!(json["athletes"][1]["bw"], 68.4);
        let text = render_report("Test Club", "Test Meet", &unweighed);
        assert!(text.contains("| 110+kg "));
        assert!(text.contains("| —  "));
    }

    #[test]
    fn a_wso_report_is_the_club_report_under_a_wso_column() {
        let club = report(Group::Club("Test Club"), "Test Meet", &stats()).to_json();
        let wso = report(Group::Wso("Carolina"), "Test Meet", &stats()).to_json();
        assert_eq!(club["summary"][0]["club"], "Test Club");
        assert_eq!(wso["summary"][0]["wso"], "Carolina");
        assert!(wso["summary"][0].get("club").is_none());
        for table in ["results", "medals", "athletes"] {
            assert_eq!(wso[table], club[table], "{table}");
        }
    }

    #[test]
    fn report_omits_athlete_table_when_results_are_not_available() {
        let mut no_results = stats();
        no_results.athlete_results.clear();

        let report = render_report("Test Club", "Upcoming Meet", &no_results);

        assert!(report.contains("PERFORMANCE STATISTICS"));
        assert!(!report.contains("ATHLETE RESULTS"));
    }

    #[test]
    fn formats_missing_and_present_medals() {
        assert_eq!(medal(None), Cell::missing().shown_as("—"));
        assert_eq!(medal(Some("bronze")), Cell::text("Bronze"));
    }

    fn athlete(name: &str, wso: Option<&str>) -> Athlete {
        Athlete {
            name: name.to_string(),
            wso: wso.map(str::to_string),
            ..Athlete::default()
        }
    }

    #[test]
    fn nobody_from_a_wso_lists_the_wsos_at_the_meet_once_each() {
        let roster = vec![
            athlete("Jane", Some("Florida")),
            athlete("John", Some("Carolina")),
            athlete("Jess", Some(" florida ")),
            athlete("Jo", None),
        ];
        assert_eq!(
            no_athletes_message(&roster, "Ohio", "Meet"),
            "No athletes found for WSO \"Ohio\" in meet \"Meet\". Available WSOs: Carolina, Florida."
        );
    }

    #[test]
    fn a_roster_that_names_no_wso_lists_none() {
        let roster = vec![athlete("Jane", None)];
        assert_eq!(
            no_athletes_message(&roster, "Ohio", "Meet"),
            "No athletes found for WSO \"Ohio\" in meet \"Meet\"."
        );
    }
}
