use anyhow::{Result, bail};
use clap::Parser;

use crate::utils::cell::Cell;
use crate::utils::filters::current_year;
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::wrapped::{get_wrapped, other_names, unscored};
use meetcal_wire::answers::{WrappedAnswer, WrappedStats};

pub(crate) const WRAPPED_YEARS: std::ops::RangeInclusive<i64> = 1900..=2100;

#[derive(Parser)]
#[command(
    name = "wrapped",
    after_help = r#"Examples:
  meetcal wrapped "Maddisen Mohnsen"
  meetcal wrapped "Maddisen Mohnsen" --year 2024"#
)]
#[command(about = "Show an athlete's calendar year in lifting")]
pub struct WrappedArgs {
    #[arg(help = "Exact athlete name")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(help = "Calendar year to summarize (defaults to the current year)")]
    #[arg(long, short = 'y', value_parser = clap::value_parser!(i32).range(WRAPPED_YEARS))]
    pub year: Option<i32>,
}

pub async fn run(args: WrappedArgs) -> Result<()> {
    let year = args.year.unwrap_or_else(current_year);
    let answer = get_wrapped(&args.name, year, year).await?;
    let (display_name, stats) = athlete_year(&args.name, year, answer)?;
    output::emit(wrapped_report(&display_name, year, &stats));
    Ok(())
}

pub fn athlete_year(
    name: &str,
    year: i32,
    answer: WrappedAnswer,
) -> Result<(String, WrappedStats)> {
    match answer {
        WrappedAnswer::Athlete { name, stats } => Ok((name, stats)),
        WrappedAnswer::NoResults { suggestions } => {
            let suggestions = other_names(name, suggestions);
            if suggestions.is_empty() {
                bail!("No results found for \"{name}\" in {year}");
            }
            bail!(
                "No exact results found for \"{name}\". Suggestions: {}",
                suggestions.join(", ")
            )
        }
        other @ (WrappedAnswer::Ambiguous { .. }
        | WrappedAnswer::Narrow
        | WrappedAnswer::TooManyResults { .. }) => Err(unscored(name, year, other)),
    }
}

#[cfg(test)]
fn render_wrapped_report(name: &str, year: i32, stats: &WrappedStats) -> String {
    wrapped_report(name, year, stats).to_text()
}

pub(crate) fn wrapped_report(name: &str, year: i32, stats: &WrappedStats) -> Report {
    let headline = Rows::one(
        [
            column("meets", "Meets"),
            column("make_rate", "Make Rate"),
            column("best_total", "Best Total"),
            column("status", "Status"),
        ],
        [
            Cell::count(stats.total_meets),
            Cell::percent(stats.make_rate()),
            Cell::kilograms(stats.best_total),
            Cell::text(&stats.year_rank),
        ],
    );
    let volume = Rows::one(
        [
            column("total_weight_lifted", "Total Weight Lifted"),
            column("best_snatch", "Best Snatch"),
            column("best_cj", "Best C&J"),
            column("average_total", "Average Total"),
        ],
        [
            Cell::kilograms(stats.total_weight_lifted),
            Cell::kilograms(stats.best_snatch),
            Cell::kilograms(stats.best_clean_jerk),
            Cell::kilograms(stats.average_total),
        ],
    );
    let journey = Rows::one(
        [
            column("top_meet", "Top Meet"),
            column("first_to_last_total", "First-to-Last Total"),
            column("longest_make_streak", "Longest Make Streak"),
            column("favorite_attempt", "Favorite Attempt"),
        ],
        [
            Cell::text_or_na(stats.top_meet.as_deref()),
            Cell::kilograms_changed(stats.improvement_from_first),
            Cell::count(stats.longest_make_streak),
            Cell::text_or_na(stats.favorite_attempt.map(ordinal).as_deref()),
        ],
    );

    Report::new()
        .titled(format!("{year} WEIGHTLIFTING WRAPPED — {name}"))
        .table("headline", headline)
        .table("volume", volume)
        .table("journey", journey)
}

fn ordinal(attempt: usize) -> String {
    match attempt {
        1 => "1st".to_string(),
        2 => "2nd".to_string(),
        3 => "3rd".to_string(),
        _ => attempt.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn stats() -> WrappedStats {
        WrappedStats {
            total_weight_lifted: 1275.0,
            total_meets: 2,
            make_percentage: 250.0 / 3.0,
            attempts_taken: 12,
            best_snatch: 113.0,
            best_clean_jerk: 150.0,
            best_total: 263.0,
            average_total: 262.5,
            top_meet: Some("2024 Carolinas WSO Championships".to_string()),
            improvement_from_first: Some(1.0),
            longest_make_streak: 8,
            favorite_attempt: Some(1),
            year_rank: "Rising Star".to_string(),
        }
    }

    #[test]
    fn a_year_without_a_recorded_attempt_has_no_make_rate() {
        let unrecorded = WrappedStats {
            attempts_taken: 0,
            make_percentage: 0.0,
            ..stats()
        };
        let json = wrapped_report("Jane Doe", 2024, &unrecorded).to_json();
        assert_eq!(json["headline"][0]["make_rate"], serde_json::Value::Null);
        assert!(render_wrapped_report("Jane Doe", 2024, &unrecorded).contains("N/A"));
    }

    #[test]
    fn refuses_an_unknown_kind_or_a_missing_field() {
        let refused = |answer| serde_json::from_value::<WrappedAnswer>(answer).is_err();
        assert!(refused(json!({"kind": "ambiguous", "names": ["A", "B"]})));
        assert!(refused(json!({"kind": "none"})));
        assert!(refused(json!({"kind": "other"})));
    }

    #[test]
    fn the_typed_name_is_no_suggestion() {
        let answer = WrappedAnswer::NoResults {
            suggestions: vec!["Maddisen Mohnsen".into()],
        };
        let error = athlete_year("maddisen  mohnsen", 2025, answer)
            .unwrap_err()
            .to_string();
        assert_eq!(error, "No results found for \"maddisen  mohnsen\" in 2025");
    }

    #[test]
    fn no_results_lists_the_other_names() {
        let answer = WrappedAnswer::NoResults {
            suggestions: vec!["Jane Doe".into(), "Janet Doe".into()],
        };
        let error = athlete_year("Janet Doe", 2026, answer)
            .unwrap_err()
            .to_string();
        assert_eq!(
            error,
            "No exact results found for \"Janet Doe\". Suggestions: Jane Doe"
        );
    }

    #[test]
    fn refuses_a_year_with_too_many_results() {
        let answer = WrappedAnswer::TooManyResults {
            name: "Jane Doe".into(),
        };
        let error = athlete_year("jane doe", 2026, answer)
            .unwrap_err()
            .to_string();
        assert!(error.contains("more results in 2026"));
        assert!(error.contains("meetcal progress \"Jane Doe\" --since 2026"));
    }

    #[test]
    fn several_or_too_many_matches_ask_for_one_name() {
        let error = athlete_year(
            "Doe",
            2026,
            WrappedAnswer::Ambiguous {
                names: vec!["Jane Doe".into(), "John Doe".into()],
                truncated: true,
            },
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("Jane Doe, John Doe, and more"));
        let error = athlete_year("Doe", 2026, WrappedAnswer::Narrow)
            .unwrap_err()
            .to_string();
        assert!(error.contains("type more of the name"));
    }

    #[test]
    fn renders_every_app_metric() {
        let report = render_wrapped_report("Jane Doe", 2026, &stats());

        for text in [
            "2026 WEIGHTLIFTING WRAPPED — Jane Doe",
            "Total Weight Lifted",
            "Best Snatch",
            "Best C&J",
            "Average Total",
            "Top Meet",
            "First-to-Last Total",
            "Longest Make Streak",
            "Favorite Attempt",
            "83.3%",
            "1st",
            "Rising Star",
        ] {
            assert!(report.contains(text), "report omitted {text}");
        }
    }

    #[test]
    fn an_improvement_shows_its_sign_and_its_absence_na() {
        let mut improved = stats();
        improved.improvement_from_first = Some(15.0);
        let json = wrapped_report("Jane Doe", 2026, &improved).to_json();
        assert_eq!(json["journey"][0]["first_to_last_total"], 15);
        assert!(render_wrapped_report("Jane Doe", 2026, &improved).contains("+15kg"));

        let one_meet = WrappedStats {
            improvement_from_first: None,
            top_meet: None,
            favorite_attempt: None,
            ..stats()
        };
        let text = render_wrapped_report("Jane Doe", 2026, &one_meet);
        assert!(text.contains("N/A"));
        assert!(!text.contains("0kg |"));
    }
}
