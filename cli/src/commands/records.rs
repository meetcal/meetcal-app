use crate::utils::backend::{queries, query};
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::filters::{Criterion, gender_as_matched, no_match};
use crate::utils::format::record_rows;
use crate::utils::output::{self, Report};
use crate::utils::stats::Gender;
use anyhow::Result;
use clap::Parser;
use meetcal_wire::answers::{Record, RecordCategory};
use meetcal_wire::weight_class::sort_by_class;
use serde_json::json;

#[derive(Parser)]
#[command(
    name = "records",
    after_help = r#"Examples:
  meetcal records --age Senior --gender Men --federation USAW"#
)]
#[command(about = "Search for Records for a given age, federation, and gender")]
pub struct RecordsArgs {
    #[arg(
        help = "Age group: U13, U15, U17, U20, U23, Youth, Junior, University, Senior, Masters 30, Masters 35, Masters 40, Masters 45, Masters 50, Masters 55, Masters 60, Masters 65, Masters 70, Masters 75, Masters 80, Masters 85, or Masters 90"
    )]
    #[arg(long, short = 'a', value_parser = crate::utils::filters::parse_name)]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = "Federation: BWL, IWF, UMWF, USAMW, USAW, or WCH")]
    #[arg(long, short = 'f', value_parser = crate::utils::filters::parse_name)]
    pub federation: String,
}

pub async fn run(args: RecordsArgs) -> Result<()> {
    let records = query(
        queries::RECORDS,
        &json!({
            "federation": args.federation,
            "ageCategory": args.age,
            "gender": args.gender.label(),
        }),
    )
    .await?;
    if records.is_empty() {
        let categories = query(
            queries::RECORD_CATEGORIES,
            &json!({ "includeFederations": HIDDEN_FEDERATIONS }),
        )
        .await?;
        let criteria = criteria(&args.age, args.gender, &args.federation);
        return Err(no_match("records", &categories, &criteria));
    }

    output::emit(report(&sort_by_class(records, |row| &row.weight_class)));

    Ok(())
}

fn criteria<'a>(
    age: &'a str,
    gender: Gender,
    federation: &'a str,
) -> [Criterion<'a, RecordCategory>; 3] {
    [
        Criterion {
            option: "--federation",
            wanted: federation,
            of: |row| &row.record_type,
        },
        Criterion {
            option: "--gender",
            wanted: gender.label(),
            of: |row| gender_as_matched(&row.gender),
        },
        Criterion {
            option: "--age",
            wanted: age,
            of: |row| &row.age_category,
        },
    ]
}

pub(crate) fn report(records: &[Record]) -> Report {
    let rows = record_rows(
        records
            .iter()
            .map(|record| (&*record.weight_class, &record.lifts)),
    );
    Report::single("records", rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use meetcal_wire::answers::RecordLifts;

    fn record(class: &str) -> Record {
        Record {
            age_category: "Senior".into(),
            gender: "Men".into(),
            weight_class: class.into(),
            record_type: "USAW".into(),
            lifts: RecordLifts {
                snatch_record: Some(100.0),
                cj_record: Some(120.0),
                total_record: Some(220.0),
                ..RecordLifts::default()
            },
        }
    }

    #[test]
    fn classes_show_with_their_unit_in_the_table_and_the_export() {
        let report = report(&[record("110+"), record("60"), record("48")]);
        let json = report.to_json();
        assert_eq!(json[0]["class"], "110+kg");
        assert_eq!(json[1]["class"], "60kg");
        let text = report.to_text();
        assert!(text.contains("| 110+kg "));
        assert!(text.contains("| 48kg "));
    }

    #[test]
    fn no_records_names_the_filter_at_fault_from_the_categories() {
        let category = |federation: &str, gender: &str, age: &str| RecordCategory {
            record_type: federation.into(),
            gender: gender.into(),
            age_category: age.into(),
        };
        let categories = [
            category("USAW", "Male", "Senior"),
            category("USAW", "Women", "Senior"),
            category("USAW", "Men", "Masters 35"),
            category("IWF", "Men", "Senior"),
        ];
        let error = |age: &str, gender: Gender, federation: &str| {
            no_match("records", &categories, &criteria(age, gender, federation)).to_string()
        };
        assert_eq!(
            error("Senior", Gender::Men, "USAWW"),
            "No records for --federation \"USAWW\". Try one of: IWF, USAW"
        );
        assert_eq!(
            error("Masters 35", Gender::Women, "USAW"),
            "No records for --age \"Masters 35\" with --federation USAW --gender Women. Try one \
             of: Senior"
        );
    }
}
