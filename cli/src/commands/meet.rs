use crate::utils::cell::Cell;
use crate::utils::output::{self, Report, Rows, column, export_only};
use crate::utils::progress;
use crate::{
    types::{athletes::SeatedAthlete, meets::NamedBests},
    utils::{
        backend::{PassRefused, queries, query},
        bests::{bests_shown, year_bests},
        filters::gender_as_matched,
        names::{NameKind, not_found},
    },
};
use std::collections::HashMap;

use anyhow::{Result, bail};
use clap::Parser;

#[derive(Parser)]
#[command(
    name = "meet",
    after_help = r#"Examples:
  meetcal meet "2026 VIRUS Weightlifting Series 1" --session-number 1 --session-platform red
  meetcal meet "2026 Virus Weightlifting Series 2, Powered by Rogue Fitness""#
)]
#[command(about = "Search for entries for a meet")]
pub struct MeetArgs {
    #[arg(help = "Meet to search for")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(help = "Session number to search for")]
    #[arg(long, short = 's', value_parser = clap::value_parser!(u32))]
    pub session_number: Option<u32>,

    #[arg(
        help = "Session platform, as the meet names it, e.g. Red, White, Blue, Stars, Stripes, Rogue or Gold (case-insensitive)"
    )]
    #[arg(long, short = 'p')]
    pub session_platform: Option<String>,

    #[arg(help = "Leave out each athlete's past-year bests (one fewer lookup per 100 athletes)")]
    #[arg(long)]
    pub no_bests: bool,
}

pub async fn run(args: MeetArgs) -> Result<()> {
    let meet_name = args.name.clone();
    let session_number = args.session_number;
    let narrowed = session_number.is_some() || args.session_platform.is_some();
    let session_platform = session_platform(args.session_platform.as_deref())?;

    let mut query_args = serde_json::Map::new();
    query_args.insert("meet".to_string(), meet_name.clone().into());
    if let Some(session_number) = session_number {
        query_args.insert("sessionNumber".to_string(), session_number.into());
    }
    if let Some(platform) = session_platform {
        query_args.insert("platform".to_string(), platform.into());
    }

    let response = query(queries::MEET_ATHLETES_SESSIONS, &query_args).await?;
    if response.is_empty() {
        let roster = if narrowed {
            query(
                queries::MEET_ATHLETES_SESSIONS,
                &serde_json::json!({ "meet": meet_name }),
            )
            .await?
        } else {
            Vec::new()
        };
        if roster.is_empty() {
            let message = format!("No athletes found for meet \"{meet_name}\"");
            return Err(not_found(NameKind::Meet, &meet_name, message).await);
        }
        bail!(empty_session_message(&meet_name, &roster));
    }

    let bests = if args.no_bests {
        None
    } else {
        let names: Vec<String> = response
            .iter()
            .map(|entry| entry.athlete.name.clone())
            .collect();
        match year_bests(&names).await {
            Ok(bests) => Some(bests),
            Err(error) if PassRefused::is(&error) => {
                progress::note(format!(
                    "Note: past-year bests are MeetCal subscriber data ({error}). Showing the \
                     start list without them."
                ));
                None
            }
            Err(error) => return Err(error),
        }
    };

    output::emit(report(&response, bests.as_ref()));

    Ok(())
}

pub(crate) fn session_platform(platform: Option<&str>) -> Result<Option<String>> {
    let Some(platform) = platform else {
        return Ok(None);
    };
    let platform = platform.trim();
    if platform.is_empty() {
        bail!("Session platform must not be blank: give the platform's name, e.g. Red or Gold");
    }
    Ok(Some(platform.to_string()))
}

pub(crate) fn report(
    athletes: &[SeatedAthlete],
    bests: Option<&HashMap<String, NamedBests>>,
) -> Report {
    let columns = [
        column("name", "Name"),
        column("age", "Age"),
        column("gender", "Gender"),
        column("adaptive", "Adaptive"),
        column("club", "Club"),
        column("class", "Class"),
        column("entry_total", "Entry Total"),
        column("session", "Session"),
        export_only("platform"),
        column("date", "Date"),
        column("weigh_in", "Weigh-In"),
        column("start", "Start"),
        column(
            "past_year_best_snatch",
            "Past-Year Bests\n(Sn / CJ / Total)",
        )
        .shown_if(bests.is_some()),
        export_only("past_year_best_cj"),
        export_only("past_year_best_total"),
    ];
    let rows = athletes.iter().map(|entry| {
        let athlete = &entry.athlete;
        let platform = athlete.session_platform.as_deref();
        let best = bests.and_then(|bests| bests.get(&athlete.name));
        let lift = |of: fn(&NamedBests) -> f64| Cell::if_lifted(best.map_or(0.0, of), "");
        [
            Cell::text(&athlete.name),
            Cell::number(athlete.age),
            Cell::text(gender_as_matched(&athlete.gender)),
            Cell::flag(athlete.adaptive),
            Cell::text(&athlete.club),
            Cell::weight_class(&athlete.weight_class),
            Cell::number(athlete.entry_total),
            Cell::optional(athlete.session_number)
                .shown_as(session_label(athlete.session_number, platform)),
            Cell::text(platform.unwrap_or_default()),
            Cell::date(entry.date.as_deref().unwrap_or_default()),
            Cell::time(entry.weigh_in_time.as_deref().unwrap_or_default()),
            Cell::time(entry.start_time.as_deref().unwrap_or_default()),
            lift(|best| best.best_snatch).shown_as(bests_shown(best)),
            lift(|best| best.best_cj),
            lift(|best| best.best_total),
        ]
    });
    Report::single("start_list", Rows::new(columns, rows))
}

pub(crate) fn empty_session_message(meet: &str, roster: &[SeatedAthlete]) -> String {
    let mut sessions: std::collections::BTreeMap<u64, Vec<String>> = Default::default();
    for SeatedAthlete { athlete, .. } in roster {
        let Some(number) = athlete.session_number else {
            continue;
        };
        let platforms = sessions.entry(number as u64).or_default();
        if let Some(platform) = athlete.session_platform.as_deref()
            && !platforms.iter().any(|known| known == platform)
        {
            platforms.push(platform.to_string());
        }
    }
    let message = format!("No athletes found in that session of meet \"{meet}\"");
    if sessions.is_empty() {
        return format!("{message}; its athletes have no sessions yet.");
    }
    let list: Vec<String> = sessions
        .into_iter()
        .map(|(number, mut platforms)| {
            platforms.sort();
            if platforms.is_empty() {
                format!("  {number}")
            } else {
                format!("  {number}: {}", platforms.join(", "))
            }
        })
        .collect();
    format!(
        "{message}. Its sessions (--session-number: --session-platform):\n{}",
        list.join("\n")
    )
}

pub(crate) fn session_label(number: Option<f64>, platform: Option<&str>) -> String {
    match (number, platform) {
        (Some(number), Some(platform)) => format!("{number} · {platform}"),
        (Some(number), None) => number.to_string(),
        (None, Some(platform)) => platform.to_string(),
        (None, None) => "Not set".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meetcal_wire::answers::Athlete;

    fn seated(name: &str, session: Option<f64>, platform: Option<&str>) -> SeatedAthlete {
        SeatedAthlete {
            athlete: Athlete {
                name: name.into(),
                age: 31.0,
                club: "Test Club".into(),
                entry_total: 180.0,
                gender: "Women".into(),
                weight_class: "63kg".into(),
                session_number: session,
                session_platform: platform.map(Into::into),
                ..Athlete::default()
            },
            date: None,
            weigh_in_time: None,
            start_time: None,
        }
    }

    #[test]
    fn a_blank_platform_is_an_error_not_the_whole_roster() {
        assert!(session_platform(Some("  ")).is_err());
        assert!(session_platform(Some("")).is_err());
        assert_eq!(session_platform(None).unwrap(), None);
        assert_eq!(
            session_platform(Some(" Red ")).unwrap().as_deref(),
            Some("Red")
        );
    }

    #[test]
    fn session_label_shows_number_and_platform() {
        assert_eq!(session_label(Some(1.0), Some("Red")), "1 · Red");
        assert_eq!(session_label(Some(2.0), None), "2");
        assert_eq!(session_label(None, None), "Not set");
    }

    #[test]
    fn an_empty_session_lists_the_meet_s_sessions() {
        let roster = [
            seated("A", Some(2.0), Some("Gold")),
            seated("B", Some(1.0), Some("Red")),
            seated("C", Some(2.0), Some("Gold")),
        ];
        assert_eq!(
            empty_session_message("Meet", &roster),
            "No athletes found in that session of meet \"Meet\". Its sessions \
             (--session-number: --session-platform):\n  1: Red\n  2: Gold"
        );
        assert_eq!(
            empty_session_message("Meet", &[]),
            "No athletes found in that session of meet \"Meet\"; its athletes have no sessions yet."
        );
    }

    #[test]
    fn exports_dates_times_session_platform_and_bests_apart() {
        let mut ada = seated("Ada Lift", Some(4.0), Some("Red"));
        ada.athlete.gender = "Female".into();
        ada.date = Some("2026-10-03".into());
        ada.start_time = Some("10:00:00".into());
        ada.weigh_in_time = Some("08:00".into());
        let mut bo = seated("Bo Lift", None, None);
        bo.athlete.adaptive = true;
        bo.athlete.gender = "Male".into();
        bo.athlete.weight_class = "+87".into();
        let athletes = [ada, bo];
        let mut bests = HashMap::new();
        bests.insert(
            "Ada Lift".to_string(),
            NamedBests {
                name: "Ada Lift".to_string(),
                best_snatch: 80.0,
                best_cj: 100.0,
                best_total: 180.0,
            },
        );
        let report = report(&athletes, Some(&bests));
        let json = report.to_json();
        assert_eq!(json[0]["session"], 4);
        assert_eq!(json[0]["platform"], "Red");
        assert_eq!(json[0]["date"], "2026-10-03");
        assert_eq!(json[0]["weigh_in"], "08:00");
        assert_eq!(json[0]["start"], "10:00");
        assert_eq!(json[0]["adaptive"], false);
        assert_eq!(json[0]["class"], "63kg");
        assert_eq!(json[0]["gender"], "Women");
        assert_eq!(json[1]["gender"], "Men");
        assert_eq!(json[1]["class"], "87+kg");
        assert_eq!(json[0]["past_year_best_total"], 180);
        assert_eq!(json[1]["session"], serde_json::Value::Null);
        assert_eq!(json[1]["platform"], serde_json::Value::Null);
        assert_eq!(json[1]["adaptive"], true);
        assert_eq!(json[1]["past_year_best_snatch"], serde_json::Value::Null);
        let text = report.to_text();
        assert!(text.contains("4 · Red"));
        assert!(text.contains("Oct 3, 2026"));
        assert!(text.contains("10:00 AM"));
        assert!(text.contains("Not set"));

        let without = super::report(&athletes, None).to_json();
        let keys = |row: &serde_json::Value| -> Vec<String> {
            row.as_object().unwrap().keys().cloned().collect()
        };
        assert_eq!(keys(&without[0]), keys(&json[0]));
        assert_eq!(without[0]["past_year_best_total"], serde_json::Value::Null);
    }
}
