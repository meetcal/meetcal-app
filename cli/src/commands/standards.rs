use anyhow::Result;
use clap::Parser;
use comfy_table::Table;
use serde::Deserialize;

use crate::utils::backend::{queries, query};
use crate::utils::filters::{Filter, gender_as_matched, is_gender, no_match, server_filters};
use crate::utils::format::{NO_VALUE, display_weight_class};
use crate::utils::output::{self, Report};
use crate::utils::stats::{Gender, number, weight_class};

#[derive(Debug, Deserialize)]
pub(crate) struct Standards {
    pub(crate) weight_class: String,
    pub(crate) standard_a: f64,
    #[serde(default)]
    pub(crate) standard_b: Option<f64>,
    pub(crate) age_category: String,
    pub(crate) gender: String,
}

#[derive(Parser)]
#[command(
    name = "standards",
    after_help = r#"Examples:
  meetcal standards --age Senior --gender Men
  meetcal standards --age U20 --gender Women --federation BWL
  meetcal standards --age Junior --gender Men --federation WCH"#
)]
#[command(
    about = "Search for A/B Standards for a given age and gender group",
    long_about = "Search for A/B Standards for a given age and gender group.\n\nUSAW's are its A and B standards. BWL's are British Weightlifting's International Minimum Qualification Standards: at Senior, A is the World Championships standard and B the European; below Senior, each age group has one standard, shown as A. WCH's are Weightlifting Canada's team selection levels: A is SR Elite, JR Elite or Youth Elite and B is Next Gen, JR 2 or Youth 2."
)]
pub struct StandardsArgs {
    #[arg(
        help = "Age group: U15, Youth, Junior, or Senior for USAW; U15, U16, U17, U18, U19, U20, U23, or Senior for BWL; Youth, Junior, or Senior for WCH"
    )]
    #[arg(long, short = 'a')]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = "Federation: USAW, BWL, or WCH (default: USAW)")]
    #[arg(long, short = 'f')]
    pub federation: Option<String>,
}

pub async fn run(args: StandardsArgs) -> Result<()> {
    let filters = server_filters([("federation", args.federation.as_deref().unwrap_or_default())]);
    let standards: Vec<Standards> = query(queries::STANDARDS, &filters).await?;
    output::emit(report(&selected(standards, &args.age, args.gender)?));

    Ok(())
}

pub(crate) fn report(standards: &[Standards]) -> Report {
    let (table, data) = tables(standards);
    Report::new().table_with_data("standards", table, data)
}

pub(crate) fn selected(
    standards: Vec<Standards>,
    age: &str,
    gender: Gender,
) -> Result<Vec<Standards>> {
    let (filtered, others): (Vec<Standards>, Vec<Standards>) =
        standards.into_iter().partition(|row| {
            row.age_category.trim().eq_ignore_ascii_case(age.trim())
                && is_gender(&row.gender, gender)
        });
    if filtered.is_empty() {
        let filters = [
            Filter {
                option: "--age",
                value: age,
            },
            Filter {
                option: "--gender",
                value: gender.label(),
            },
        ];
        let rows: Vec<Vec<&str>> = others
            .iter()
            .map(|row| vec![row.age_category.as_str(), gender_as_matched(&row.gender)])
            .collect();
        return Err(no_match("standards", &filters, &rows));
    }
    Ok(lightest_first(filtered))
}

fn lightest_first(mut standards: Vec<Standards>) -> Vec<Standards> {
    standards.sort_by(|a, b| {
        class_key(&a.weight_class)
            .partial_cmp(&class_key(&b.weight_class))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.standard_a.total_cmp(&b.standard_a))
    });
    standards
}

fn class_key(class: &str) -> (bool, f64, bool) {
    match weight_class(class) {
        Some(class) => {
            let plus = class.ends_with('+');
            let weight = class.trim_end_matches('+').parse().unwrap_or(f64::MAX);
            (false, weight, plus)
        }
        None => (true, 0.0, false),
    }
}

fn tables(standards: &[Standards]) -> (Table, Table) {
    let mut table = Table::new();
    let mut data = Table::new();
    table.set_header(vec!["Class", "A", "B"]);
    data.set_header(vec!["Class", "A", "B"]);
    let level = |value: Option<f64>, missing: &str| match value {
        Some(value) if value > 0.0 => number(value),
        _ => missing.to_string(),
    };
    for row in standards {
        let weight_class = display_weight_class(&row.weight_class);
        table.add_row(vec![
            weight_class.clone(),
            level(Some(row.standard_a), NO_VALUE),
            level(row.standard_b, NO_VALUE),
        ]);
        data.add_row(vec![
            weight_class,
            level(Some(row.standard_a), ""),
            level(row.standard_b, ""),
        ]);
    }
    (table, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: &str = r#"[
        {
            "weight_class": "Senior",
            "standard_a": 140,
            "standard_b": 120,
            "age_category": "Senior",
            "gender": "Men"
        },
        {
            "weight_class": "Senior",
            "standard_a": 130,
            "standard_b": 110,
            "age_category": "Senior",
            "gender": "Men"
        }
    ]"#;

    #[test]
    fn parse_backend_response() {
        let standards: Vec<Standards> = serde_json::from_str(JSON).unwrap();

        let row = &standards[0];

        assert_eq!(row.weight_class, "Senior");
        assert_eq!(row.standard_a, 140.0);
        assert_eq!(row.standard_b, Some(120.0));
    }

    fn standard(class: &str, a: f64, b: f64) -> Standards {
        Standards {
            weight_class: class.into(),
            standard_a: a,
            standard_b: Some(b),
            age_category: "U15".into(),
            gender: "Men".into(),
        }
    }

    #[test]
    fn sorting() {
        let standards = vec![
            standard("+95kg", 310.0, 0.0),
            standard("60kg", 197.0, 0.0),
            standard("56kg", 181.0, 0.0),
            standard("+94kg", 310.0, 0.0),
            standard("55kg", 184.0, 0.0),
            standard("Open", 1.0, 0.0),
        ];
        let classes: Vec<String> = selected(standards, " u15", Gender::Men)
            .unwrap()
            .into_iter()
            .map(|row| row.weight_class)
            .collect();
        assert_eq!(classes, ["55kg", "56kg", "60kg", "+94kg", "+95kg", "Open"]);
    }

    #[test]
    fn classes_show_with_their_unit_in_the_table_and_the_export() {
        let (table, data) = tables(&[
            standard("55", 184.0, 170.0),
            standard("+94kg", 310.0, 290.0),
        ]);
        let report = Report::new().table_with_data("standards", table, data);
        let json = report.to_json();
        assert_eq!(json[0]["class"], "55kg");
        assert_eq!(json[1]["class"], "94+kg");
        assert!(report.to_text().contains("| 94+kg "));
    }

    #[test]
    fn a_missing_level_is_no_standard() {
        let report = {
            let (table, data) = tables(&[standard("55kg", 184.0, 0.0)]);
            Report::new().table_with_data("standards", table, data)
        };
        assert_eq!(report.to_json()[0]["b"], serde_json::Value::Null);
        assert_eq!(report.to_json()[0]["a"], 184);
        assert!(report.to_text().contains('—'));
    }

    #[test]
    fn a_standard_without_b_reads_and_shows_no_b() {
        let standards: Vec<Standards> = serde_json::from_str(
            r#"[{"federation":"BWL","weight_class":"94kg","standard_a":300,"standard_b":null,"age_category":"U20","gender":"Men"}]"#,
        )
        .unwrap();
        assert_eq!(standards[0].standard_b, None);
        let (table, data) = tables(&standards);
        let report = Report::new().table_with_data("standards", table, data);
        assert_eq!(report.to_json()[0]["a"], 300);
        assert_eq!(report.to_json()[0]["b"], serde_json::Value::Null);
    }

    #[test]
    fn rejects_missing_field() {
        let bad_json = r#"[
            {
                "weight_class": "Senior",
                "standard_a": 140
            }
        ]"#;

        let result: Result<Vec<Standards>, _> = serde_json::from_str(bad_json);
        assert!(result.is_err());
    }
}
