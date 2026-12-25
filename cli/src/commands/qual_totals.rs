use anyhow::Result;
use clap::Parser;
use serde_json::json;

use crate::types::standards::{QualifyingTotal, QualifyingTotalCategory};
use crate::utils::backend::{queries, query};
use crate::utils::cell::Cell;
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::filters::{Criterion, gender_as_matched, no_match};
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::stats::Gender;

#[derive(Parser)]
#[command(
    name = "qualifying-totals",
    after_help = r#"Examples:
  meetcal qualifying-totals --age Junior --gender Men --event "2027 Nationals"
  meetcal qualifying-totals --age "Masters 30" --gender Women --event "2027 Canadian Masters Championships"
  meetcal qualifying-totals --age U20 --gender Women --event "2027 English Age Group Championships""#
)]
#[command(about = "Search for Qualifying Totals for a given age, gender, and event")]
pub struct QualTotalsArgs {
    #[arg(
        help = "Age groups include U11, U13, U15, U17, U20, U23, U25, Junior, University, Senior, Masters 30, Masters 35, Masters 40, Masters 45, Masters 50, Masters 55, Masters 60, Masters 65, Masters 70, Masters 75, Masters 80, Masters 85, or Masters 90"
    )]
    #[arg(long, short = 'a', value_parser = crate::utils::filters::parse_name)]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = "Event to search for")]
    #[arg(long, short = 'e', value_parser = crate::utils::filters::parse_name)]
    pub event: String,
}

pub async fn run(args: QualTotalsArgs) -> Result<()> {
    let totals: Vec<QualifyingTotal> = query(
        queries::QUALIFYING_TOTALS,
        &json!({
            "event": args.event,
            "ageCategory": args.age,
            "gender": args.gender.label(),
            "includeFederations": HIDDEN_FEDERATIONS,
        }),
    )
    .await?;
    if totals.is_empty() {
        let categories: Vec<QualifyingTotalCategory> = query(
            queries::QUALIFYING_TOTAL_CATEGORIES,
            &json!({ "includeFederations": HIDDEN_FEDERATIONS }),
        )
        .await?;
        let criteria = criteria(&args.age, args.gender, &args.event);
        return Err(no_match("qualifying totals", &categories, &criteria));
    }

    output::emit(report(&totals));

    Ok(())
}

fn criteria<'a>(
    age: &'a str,
    gender: Gender,
    event: &'a str,
) -> [Criterion<'a, QualifyingTotalCategory>; 3] {
    [
        Criterion {
            option: "--age",
            wanted: age,
            of: |row| &row.age_category,
        },
        Criterion {
            option: "--gender",
            wanted: gender.label(),
            of: |row| gender_as_matched(&row.gender),
        },
        Criterion {
            option: "--event",
            wanted: event,
            of: |row| &row.event_name,
        },
    ]
}

pub(crate) fn report(totals: &[QualifyingTotal]) -> Report {
    let invites = totals.iter().any(|total| total.invitation_total.is_some());
    let shared = totals
        .first()
        .is_some_and(|first| totals.iter().any(|row| row.federation != first.federation));
    let columns = [
        column("class", "Class"),
        column("total", "Total"),
        column("invitation", "Invitation").shown_if(invites),
        column("federation", "Federation").shown_if(shared),
    ];
    let rows = totals.iter().map(|total| {
        [
            Cell::weight_class(&total.weight_class),
            Cell::number(total.qualifying_total),
            Cell::optional(total.invitation_total),
            Cell::text(total.federation.as_deref().unwrap_or_default()),
        ]
    });
    Report::single("qualifying_totals", Rows::new(columns, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn total(age: &str, gender: &str, event: &str, class: &str) -> QualifyingTotal {
        QualifyingTotal {
            federation: Some("USAW".into()),
            qualifying_total: 200.0,
            invitation_total: None,
            event_name: event.into(),
            gender: gender.into(),
            age_category: age.into(),
            weight_class: class.into(),
        }
    }

    fn totals() -> Vec<QualifyingTotal> {
        vec![
            total("Junior", "Men", "2027 Nationals", "60"),
            total("Junior", "Women", "2027 Nationals", "48"),
            total("Senior ", "Men", "2027 Finals", "65"),
        ]
    }

    #[test]
    fn classes_show_with_their_unit() {
        let json = report(&[
            total("Junior", "Men", "2027 Nationals", "60"),
            total("Junior", "Men", "2027 Nationals", "+110"),
        ])
        .to_json();
        assert_eq!(json[0]["class"], "60kg");
        assert_eq!(json[1]["class"], "110+kg");
    }

    #[test]
    fn only_same_named_events_from_different_federations_show_a_federation_column() {
        let us = total("Senior", "Women", "Shared Open", "61");
        let mut canada = total("Senior", "Women", "Shared Open", "61");
        canada.federation = Some("WCH".into());
        canada.qualifying_total = 187.0;
        let shared = report(&[us, canada]);
        assert!(shared.to_text().contains("Federation"));
        assert_eq!(shared.to_json()[1]["federation"], "WCH");
        assert_eq!(shared.to_json()[1]["total"], 187);
        let one_federation = report(&totals());
        assert!(!one_federation.to_text().contains("Federation"));
        assert_eq!(one_federation.to_json()[0]["federation"], "USAW");
    }

    #[test]
    fn invitation_totals_show_only_when_an_event_has_them_and_always_export() {
        let mut invited = total("U20", "Men", "2027 English Age Group Championships", "94");
        invited.invitation_total = Some(289.0);
        let with_invitations = report(&[invited]);
        assert!(with_invitations.to_text().contains("Invitation"));
        assert_eq!(with_invitations.to_json()[0]["invitation"], 289);
        let without = report(&totals());
        assert!(!without.to_text().contains("Invitation"));
        assert!(without.to_json()[0]["invitation"].is_null());
        assert_eq!(without.export_keys(), with_invitations.export_keys());
    }

    #[test]
    fn no_totals_names_the_filter_at_fault_from_the_categories() {
        let category = |age: &str, gender: &str, event: &str| QualifyingTotalCategory {
            event_name: event.into(),
            gender: gender.into(),
            age_category: age.into(),
        };
        let categories = [
            category("Junior", "Men", "2027 Nationals"),
            category("Senior ", "Men", "2027 Finals"),
        ];
        let error = |age: &str, event: &str| {
            let criteria = criteria(age, Gender::Men, event);
            no_match("qualifying totals", &categories, &criteria).to_string()
        };
        assert_eq!(
            error("Junior", "2027 Nationls"),
            "No qualifying totals for --event \"2027 Nationls\" with --age Junior --gender Men. \
             Try one of: 2027 Nationals"
        );
        assert_eq!(
            error("senior", "2027 Nationals"),
            "No qualifying totals for --event \"2027 Nationals\" with --age senior --gender Men. \
             Try one of: 2027 Finals"
        );
    }
}
