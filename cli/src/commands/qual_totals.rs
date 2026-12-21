use anyhow::Result;
use clap::Parser;
use comfy_table::Table;
use serde::Deserialize;
use serde_json::json;

use crate::utils::backend::{HIDDEN_FEDERATIONS, queries, query};
use crate::utils::filters::{
    Filter, gender_as_matched, is_gender, no_match, same_ignoring_case_and_surrounding_space,
    server_filters,
};
use crate::utils::format::display_weight_class;
use crate::utils::output::{self, Report};
use crate::utils::stats::Gender;

#[derive(Debug, Deserialize)]
pub(crate) struct QualifyingTotal {
    pub(crate) federation: Option<String>,
    pub(crate) qualifying_total: f64,
    #[serde(default)]
    pub(crate) invitation_total: Option<f64>,
    pub(crate) event_name: String,
    pub(crate) gender: String,
    pub(crate) age_category: String,
    pub(crate) weight_class: String,
}

#[derive(Parser)]
#[command(
    name = "qualifying-totals",
    after_help = r#"Examples:
  meetcal qualifying-totals --age Junior --gender Men --event "2027 Nationals"
  meetcal qualifying-totals --age "Masters 30" --gender Women --event "2027 Canadian Masters Championships"
  meetcal qualifying-totals --age U20 --gender Women --event "English Age Group Championships 2027""#
)]
#[command(about = "Search for Qualifying Totals for a given age, gender, and event")]
pub struct QualTotalsArgs {
    #[arg(
        help = "Age groups include U11, U13, U15, U17, U20, U23, U25, Junior, University, Senior, Masters 30, Masters 35, Masters 40, Masters 45, Masters 50, Masters 55, Masters 60, Masters 65, Masters 70, Masters 75, Masters 80, Masters 85, or Masters 90"
    )]
    #[arg(long, short = 'a')]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = "Event to search for")]
    #[arg(long, short = 'e', value_parser = crate::utils::filters::parse_name)]
    pub event: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QualifyingTotalCategory {
    pub(crate) event_name: String,
    pub(crate) gender: String,
    pub(crate) age_category: String,
}

pub async fn run(args: QualTotalsArgs) -> Result<()> {
    let mut filters = server_filters([
        ("event", args.event.as_str()),
        ("ageCategory", args.age.as_str()),
        ("gender", args.gender.label()),
    ]);
    filters.insert("includeFederations".into(), json!(HIDDEN_FEDERATIONS));
    let totals: Vec<QualifyingTotal> = query(queries::QUALIFYING_TOTALS, &filters).await?;
    let matching = match selected(totals, &args.age, args.gender, &args.event) {
        Ok(matching) => matching,
        Err(_) => {
            let categories: Vec<QualifyingTotalCategory> = query(
                queries::QUALIFYING_TOTAL_CATEGORIES,
                &json!({ "includeFederations": HIDDEN_FEDERATIONS }),
            )
            .await?;
            let rows: Vec<Vec<&str>> = categories
                .iter()
                .map(|row| {
                    vec![
                        row.age_category.as_str(),
                        gender_as_matched(&row.gender),
                        row.event_name.as_str(),
                    ]
                })
                .collect();
            return Err(unmatched(&args.age, args.gender, &args.event, &rows));
        }
    };

    output::emit(report(matching));

    Ok(())
}

pub(crate) fn report(totals: Vec<QualifyingTotal>) -> Report {
    let invitations = totals.iter().any(|total| total.invitation_total.is_some());
    let shared = totals
        .first()
        .is_some_and(|first| totals.iter().any(|row| row.federation != first.federation));
    let mut table = Table::new();
    let mut headers = vec!["Class", "Total"];
    if invitations {
        headers.push("Invitation");
    }
    if shared {
        headers.push("Federation");
    }
    table.set_header(headers);
    for total in totals {
        let mut row = vec![
            display_weight_class(&total.weight_class),
            total.qualifying_total.to_string(),
        ];
        if invitations {
            row.push(
                total
                    .invitation_total
                    .map(|value| value.to_string())
                    .unwrap_or_default(),
            );
        }
        if shared {
            row.push(total.federation.unwrap_or_default());
        }
        table.add_row(row);
    }
    Report::single("qualifying_totals", table)
}

pub(crate) fn selected(
    totals: Vec<QualifyingTotal>,
    age: &str,
    gender: Gender,
    event: &str,
) -> Result<Vec<QualifyingTotal>> {
    let same = same_ignoring_case_and_surrounding_space;
    let (matching, others): (Vec<QualifyingTotal>, Vec<QualifyingTotal>) =
        totals.into_iter().partition(|row| {
            same(&row.age_category, age)
                && is_gender(&row.gender, gender)
                && same(&row.event_name, event)
        });
    if matching.is_empty() {
        let rows: Vec<Vec<&str>> = others
            .iter()
            .map(|row| {
                vec![
                    row.age_category.as_str(),
                    gender_as_matched(&row.gender),
                    row.event_name.as_str(),
                ]
            })
            .collect();
        return Err(unmatched(age, gender, event, &rows));
    }
    Ok(matching)
}

fn unmatched(age: &str, gender: Gender, event: &str, rows: &[Vec<&str>]) -> anyhow::Error {
    let filters = [
        Filter {
            option: "--age",
            value: age,
        },
        Filter {
            option: "--gender",
            value: gender.label(),
        },
        Filter {
            option: "--event",
            value: event,
        },
    ];
    no_match("qualifying totals", &filters, rows)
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
        let json = report(vec![
            total("Junior", "Men", "2027 Nationals", "60"),
            total("Junior", "Men", "2027 Nationals", "+110"),
        ])
        .to_json();
        assert_eq!(json[0]["class"], "60kg");
        assert_eq!(json[1]["class"], "110+kg");
    }

    #[test]
    fn only_same_named_events_from_different_federations_need_a_federation_column() {
        let us = total("Senior", "Women", "Shared Open", "61");
        let mut canada = total("Senior", "Women", "Shared Open", "61");
        canada.federation = Some("WCH".into());
        canada.qualifying_total = 187.0;
        let json = report(vec![us, canada]).to_json();
        assert_eq!(json[0]["federation"], "USAW");
        assert_eq!(json[1]["federation"], "WCH");
        assert_eq!(json[1]["total"], 187);
        assert_eq!(report(totals()).to_json()[0].get("federation"), None);
    }

    #[test]
    fn invitation_totals_show_only_when_an_event_has_them() {
        let mut invited = total("U20", "Men", "English Age Group Championships 2027", "94");
        invited.invitation_total = Some(289.0);
        let json = report(vec![invited]).to_json();
        assert_eq!(json[0]["invitation"], 289);
        let json = report(totals()).to_json();
        assert_eq!(json[0].get("invitation"), None);
    }

    #[test]
    fn totals_match_ignoring_case_and_space_for_either_gender() {
        let classes = |age: &str, gender: Gender, event: &str| -> Vec<String> {
            selected(totals(), age, gender, event)
                .unwrap()
                .into_iter()
                .map(|row| row.weight_class)
                .collect()
        };
        assert_eq!(classes(" junior", Gender::Men, "2027 nationals "), ["60"]);
        assert_eq!(classes("Junior", Gender::Women, "2027 Nationals"), ["48"]);
        assert_eq!(classes("Senior", Gender::Men, "2027 Finals"), ["65"]);
    }

    #[test]
    fn a_total_filter_that_matches_nothing_names_the_filter_at_fault() {
        let error = selected(totals(), "Junior", Gender::Men, "2027 Nationls")
            .expect_err("matched nothing")
            .to_string();
        assert_eq!(
            error,
            "No qualifying totals for --event \"2027 Nationls\" with --age Junior --gender Men. \
             Try one of: 2027 Nationals"
        );
    }

    const JSON: &str = r#"[
        {
            "qualifying_total": 285,
            "event_name": "Nationals",
            "gender": "Men",
            "age_category": "Senior",
            "weight_class": "81kg"
        }
    ]"#;

    #[test]
    fn parse_backend_response() {
        let totals: Vec<QualifyingTotal> = serde_json::from_str(JSON).unwrap();

        let row = &totals[0];
        assert_eq!(row.qualifying_total, 285.0);
        assert_eq!(row.event_name, "Nationals");
        assert_eq!(row.gender, "Men");
        assert_eq!(row.age_category, "Senior");
        assert_eq!(row.weight_class, "81kg");
    }

    #[test]
    fn rejects_missing_field() {
        let bad_json = r#"[{ "qualifying_total": 285, "gender": "Men" }]"#;
        let result: Result<Vec<QualifyingTotal>, _> = serde_json::from_str(bad_json);
        assert!(result.is_err());
    }
}
