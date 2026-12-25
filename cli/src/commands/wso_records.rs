use anyhow::{Result, bail};
use clap::Parser;

use crate::{
    types::wso::WSORecord,
    utils::{
        backend::{queries, query},
        federations::HIDDEN_FEDERATIONS,
        format::{RecordRow, record_tables},
        names::{RECORD_REGION_HELP, unknown_record_region, wso_age_groups},
        output::{self, Report},
        stats::Gender,
        weight_class::sort_by_class,
    },
};

#[derive(Parser)]
#[command(
    name = "wso-records",
    after_help = r#"Examples:
  meetcal wso-records --age Senior --gender Men --wso Carolina
  meetcal wso-records --age "Masters 30" --gender Women --wso QC
  meetcal wso-records --age U17 --gender Women --wso Wales"#
)]
#[command(
    about = "Search US WSO, British home nation and Canadian provincial records by age group and gender"
)]
pub struct WsoRecordsArgs {
    #[arg(
        help = "Run `meetcal wsos <WSO>` for the region's age groups. They can include U11, U13, U14, U15, U16, U17, U18, U20, U23, Youth, Junior, Senior, Masters 30, Masters 35, Masters 40, Masters 45, Masters 50, Masters 55, Masters 60, Masters 65, Masters 70, Masters 75, Masters 80, Masters 85, or Masters 90"
    )]
    #[arg(long, short = 'a')]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = RECORD_REGION_HELP)]
    #[arg(long, short = 'w', value_parser = crate::utils::filters::parse_name)]
    pub wso: String,
}

pub async fn run(args: WsoRecordsArgs) -> Result<()> {
    let age = args.age;
    let gender = args.gender.label();
    let wso = args.wso;

    let query_args = serde_json::json!({ "ageCategory": age, "gender": gender, "wso": wso, "includeFederations": HIDDEN_FEDERATIONS });
    let records: Vec<WSORecord> = query(queries::WSO_RECORDS, &query_args).await?;
    if records.is_empty() {
        let groups = wso_age_groups(&wso).await?;
        if groups.is_empty() {
            return Err(unknown_record_region(&wso).await);
        }
        bail!(
            "No {gender} {age} records for \"{wso}\". Available age groups include {}.",
            groups.join(", ")
        );
    }
    let sorted = sort_by_class(records, |r| r.weight_class.as_str());

    output::emit(report(&sorted));

    Ok(())
}

pub(crate) fn report(records: &[WSORecord]) -> Report {
    let (table, data) = record_tables(records.iter().map(|record| RecordRow {
        weight_class: &record.weight_class,
        snatch: (record.snatch_record, record.snatch_by.as_ref()),
        cj: (record.cj_record, record.cj_by.as_ref()),
        total: (record.total_record, record.total_by.as_ref()),
    }));
    Report::new().table_with_data("wso_records", table, data)
}
