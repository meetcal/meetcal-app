use std::collections::BTreeMap;

use anyhow::Result;
use clap::Parser;
use serde_json::json;

use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::filters::{Criterion, narrow, parse_date};
use crate::utils::names::{NameKind, not_found};
use crate::utils::output::{self, Report, Rows, column};
use meetcal_wire::answers::ScheduleRow;

#[derive(Parser)]
#[command(
    name = "schedule",
    after_help = r#"Examples:
  meetcal schedule "2026 Florida State Championships (WSO Championships)"
  meetcal schedule "2026 Florida State Championships (WSO Championships)" --date 2026-09-26"#
)]
#[command(
    about = "Show a meet's session schedule: each session's date, platform, weigh-in and start times (in the meet's time zone), and weight classes"
)]
pub struct ScheduleArgs {
    #[arg(help = "Exact meet name (see `meetcal meets`)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(help = "Only this day's sessions (YYYY-MM-DD)")]
    #[arg(long, short = 'd', value_parser = parse_date)]
    pub date: Option<String>,

    #[arg(help = "Only this platform's sessions (case-insensitive)")]
    #[arg(long, short = 'p')]
    pub platform: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Session {
    pub(crate) date: String,
    pub(crate) session: u32,
    pub(crate) platform: String,
    pub(crate) weigh_in_time: String,
    pub(crate) start_time: String,
    pub(crate) weight_classes: Vec<String>,
}

pub async fn run(args: ScheduleArgs) -> Result<()> {
    let rows: Vec<ScheduleRow> =
        query(queries::MEET_SCHEDULE, &json!({ "meet": args.name })).await?;
    if rows.is_empty() {
        let message = format!("No schedule found for meet \"{}\"", args.name);
        return Err(not_found(NameKind::Meet, &args.name, message).await);
    }

    let all = sessions(rows);
    fn given(value: &Option<String>) -> Option<&str> {
        value.as_deref().filter(|value| !value.is_empty())
    }
    let (date, platform) = (given(&args.date), given(&args.platform));
    let criteria: Vec<Criterion<Session>> = [
        date.map(|wanted| Criterion {
            option: "--date",
            wanted,
            of: |session: &Session| &session.date,
        }),
        platform.map(|wanted| Criterion {
            option: "--platform",
            wanted,
            of: |session: &Session| &session.platform,
        }),
    ]
    .into_iter()
    .flatten()
    .collect();
    let sessions = narrow("sessions", all, &criteria)?;

    output::emit(report(&sessions));
    Ok(())
}

pub(crate) fn report(sessions: &[Session]) -> Report {
    let columns = [
        column("date", "Date"),
        column("session", "Session"),
        column("platform", "Platform"),
        column("weigh_in", "Weigh-In"),
        column("start", "Start"),
        column("weight_classes", "Weight Classes"),
    ];
    let rows = sessions.iter().map(|session| {
        [
            Cell::date(&session.date),
            Cell::number(session.session.into()),
            Cell::text(&session.platform),
            Cell::time(&session.weigh_in_time),
            Cell::time(&session.start_time),
            Cell::text(session.weight_classes.join(", ")),
        ]
    });
    Report::single("sessions", Rows::new(columns, rows))
}

pub(crate) fn sessions(rows: Vec<ScheduleRow>) -> Vec<Session> {
    let mut order = Vec::new();
    let mut grouped: BTreeMap<(String, u32, String), Session> = BTreeMap::new();
    for row in rows {
        let session = row.session_id as u32;
        let key = (row.date.clone(), session, row.platform.clone());
        let entry = grouped.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            Session {
                date: row.date,
                session,
                platform: row.platform,
                weigh_in_time: row.weigh_in_time,
                start_time: row.start_time,
                weight_classes: Vec::new(),
            }
        });
        if !entry.weight_classes.contains(&row.weight_class) {
            entry.weight_classes.push(row.weight_class);
        }
    }
    order
        .into_iter()
        .filter_map(|key| grouped.remove(&key))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(date: &str, session: f64, platform: &str, class: &str) -> ScheduleRow {
        ScheduleRow {
            date: date.to_string(),
            session_id: session,
            platform: platform.to_string(),
            weigh_in_time: "08:00".to_string(),
            start_time: "10:00".to_string(),
            weight_class: class.to_string(),
        }
    }

    #[test]
    fn groups_weight_classes_by_session_in_schedule_order() {
        let grouped = sessions(vec![
            row("2026-10-03", 1.0, "Red", "W 58"),
            row("2026-10-03", 1.0, "Red", "W 63"),
            row("2026-10-03", 1.0, "Blue", "M 60"),
            row("2026-10-03", 1.0, "Red", "W 58"),
            row("2026-10-04", 2.0, "Red", "M 88"),
        ]);
        assert_eq!(grouped.len(), 3);
        assert_eq!(grouped[0].platform, "Red");
        assert_eq!(grouped[0].weight_classes, ["W 58", "W 63"]);
        assert_eq!(grouped[1].platform, "Blue");
        assert_eq!(grouped[2].session, 2);
    }
}
