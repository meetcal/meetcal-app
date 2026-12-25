use anyhow::Result;
use clap::Parser;
use serde_json::json;

use crate::utils::backend::{FunctionError, queries, query};
use crate::utils::cell::Cell;
use crate::utils::format::date_range;
use crate::utils::names::{NameKind, not_found};
use crate::utils::output::{self, Report, Rows, column, export_only};
use meetcal_wire::answers::Meet;

#[derive(Parser)]
#[command(
    name = "meet-info",
    after_help = r#"Examples:
  meetcal meet-info "2026 Florida State Championships (WSO Championships)""#
)]
#[command(
    about = "Show a meet's details: dates, status, venue and address, time zone, and venue maps"
)]
pub struct MeetInfoArgs {
    #[arg(help = "Exact meet name (see `meetcal meets`)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,
}

pub async fn run(args: MeetInfoArgs) -> Result<()> {
    let meet: Meet = match query(queries::MEET_DETAILS, &json!({ "meet": args.name })).await {
        Ok(meet) => meet,
        Err(error) if is_unknown_meet(&error) => {
            let message = format!("No meet named \"{}\"", args.name);
            return Err(not_found(NameKind::Meet, &args.name, message).await);
        }
        Err(error) => return Err(error),
    };
    output::emit(report(&meet));
    Ok(())
}

pub(crate) fn report(meet: &Meet) -> Report {
    let columns = [
        column("meet", "Meet"),
        column("start_date", "Dates"),
        export_only("end_date"),
        column("status", "Status"),
        column("federation", "Federation"),
        column("venue", "Venue"),
        column("address", "Address"),
        column("time_zone", "Time Zone"),
        column("apple_maps", "Apple Maps"),
        column("venue_map", "Venue Map"),
    ];
    let cells = [
        Cell::text(&meet.name),
        Cell::text(&meet.start_date).shown_as(date_range(&meet.start_date, &meet.end_date)),
        Cell::text(&meet.end_date),
        Cell::text(&meet.status),
        Cell::text(&meet.federation),
        Cell::text(&meet.venue_name),
        Cell::text(address(meet)),
        Cell::text(&meet.time_zone),
        Cell::text(meet.venue_map_apple_url.as_deref().unwrap_or_default()),
        Cell::text(meet.venue_map_pdf_url.as_deref().unwrap_or_default()),
    ];
    Report::new().list("meet", Rows::one(columns, cells))
}

pub(crate) fn is_unknown_meet(error: &anyhow::Error) -> bool {
    FunctionError::status_of(error) == Some(404)
}

pub(crate) fn address(meet: &Meet) -> String {
    let state_zip = [meet.venue_state.trim(), meet.venue_zip.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    [
        meet.venue_street.trim(),
        meet.venue_city.trim(),
        state_zip.as_str(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_meet_is_the_querys_404_whatever_it_says() {
        let failed = |status: Option<u16>, reason: &str| {
            anyhow::Error::from(FunctionError {
                function: "meets:details".to_string(),
                status,
                reason: reason.to_string(),
            })
            .context("reading the meet")
        };
        assert!(is_unknown_meet(&failed(Some(404), "meet not found")));
        assert!(is_unknown_meet(&failed(Some(404), "no meet by that name")));
        assert!(!is_unknown_meet(&failed(Some(400), "meet not found")));
        assert!(!is_unknown_meet(&failed(None, "meet not found")));
        assert!(!is_unknown_meet(&anyhow::anyhow!("meet not found")));
    }

    #[test]
    fn address_joins_the_parts_it_has() {
        let mut meet = Meet {
            name: "Test Meet".to_string(),
            federation: "USAW".to_string(),
            status: "upcoming".to_string(),
            start_date: "2026-10-03".to_string(),
            end_date: "2026-10-03".to_string(),
            time_zone: "America/New_York".to_string(),
            venue_name: "Arena".to_string(),
            venue_street: "1 Main St".to_string(),
            venue_city: "Orlando".to_string(),
            venue_state: "FL".to_string(),
            venue_zip: "32801".to_string(),
            venue_map_pdf_url: None,
            venue_map_apple_url: None,
        };
        assert_eq!(address(&meet), "1 Main St, Orlando, FL 32801");
        meet.venue_street.clear();
        meet.venue_zip.clear();
        assert_eq!(address(&meet), "Orlando, FL");
        let table = report(&meet).to_text();
        assert!(table.contains("Oct 3, 2026"));
        assert!(!table.contains("Venue Map"));
        let json = report(&meet).to_json();
        assert_eq!(json[0]["meet"], "Test Meet");
        assert_eq!(json[0]["start_date"], "2026-10-03");
        assert_eq!(json[0]["venue_map"], serde_json::Value::Null);
    }
}
