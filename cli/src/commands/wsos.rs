use anyhow::Result;
use clap::Parser;

use crate::utils::cell::Cell;
use crate::utils::names::{
    RECORD_REGION_HELP, registration_wsos, unknown_record_region, wso_age_groups, wsos,
};
use crate::utils::output::{self, Report, Rows, column};

#[derive(Parser)]
#[command(
    name = "wsos",
    after_help = r#"Examples:
  meetcal wsos
  meetcal wsos Carolina
  meetcal wsos Ontario
  meetcal wsos Scotland"#
)]
#[command(
    about = "List US WSOs, British home nations and Canadian provinces or show one region’s age groups"
)]
pub struct WsosArgs {
    #[arg(help = RECORD_REGION_HELP)]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: Option<String>,
}

pub async fn run(args: WsosArgs) -> Result<()> {
    let Some(wso) = args.wso else {
        let records = wsos().await?;
        let registrations = registration_wsos().await?;
        output::emit(report(&registrations, &records));
        return Ok(());
    };

    let groups = wso_age_groups(&wso).await?;
    if groups.is_empty() {
        return Err(unknown_record_region(&wso).await);
    }
    output::emit(age_groups_report(groups));
    Ok(())
}

pub(crate) fn report(registrations: &[String], records: &[String]) -> Report {
    let mut names: Vec<&String> = records.iter().chain(registrations).collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    let columns = [
        column("wso", "WSO"),
        column("registrations", "Registrations"),
        column("records", "Records"),
    ];
    let rows = names.into_iter().map(|name| {
        [
            Cell::text(name),
            Cell::flag(registrations.contains(name)),
            Cell::flag(records.contains(name)),
        ]
    });
    Report::single("wsos", Rows::new(columns, rows))
}

pub(crate) fn age_groups_report(groups: Vec<String>) -> Report {
    Report::single(
        "age_groups",
        Rows::names(column("age_group", "Age Group"), groups),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn lists_registration_and_record_names_side_by_side() {
        let registrations = names(&["California North Central", "Florida", "Mountain North"]);
        let records = names(&["California North", "Florida"]);
        let json = report(&registrations, &records).to_json();
        assert_eq!(
            json,
            json!([
                { "wso": "California North", "registrations": false, "records": true },
                { "wso": "California North Central", "registrations": true, "records": false },
                { "wso": "Florida", "registrations": true, "records": true },
                { "wso": "Mountain North", "registrations": true, "records": false },
            ])
        );
    }
}
