use anyhow::Result;
use clap::Parser;
use comfy_table::Table;
use serde_json::Map;

use crate::types::group::{GroupLifter, GroupYear, GroupYears};
use crate::utils::backend::functions;
use crate::utils::format::us_date;
use crate::utils::groups::Group;
use crate::utils::output::{self, Report};
use crate::utils::stats::{SINCLAIR_LABEL, number, percent, points};

#[derive(Parser)]
#[command(
    name = "club-trends",
    after_help = r#"Examples:
  meetcal club-trends "Texas Barbell Club""#
)]
#[command(
    about = "Show a club's results year by year: athletes, meets, make rate, weight lifted, best total, PRs and medals; then its top lifters of all time. Counts results at meets where the athlete was registered with the club"
)]
pub struct ClubTrendsArgs {
    #[arg(help = "Exact club name (see `meetcal clubs`)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub club: String,

    #[arg(help = "Leave out the medals, which take the longest to count")]
    #[arg(long)]
    pub no_medals: bool,
}

#[derive(Parser)]
#[command(
    name = "wso-trends",
    after_help = r#"Examples:
  meetcal wso-trends Florida"#
)]
#[command(
    about = "Show a WSO's results year by year: athletes, meets, make rate, weight lifted, best total, PRs and medals; then its top lifters of all time. Counts results at meets where the athlete was registered with the WSO"
)]
pub struct WsoTrendsArgs {
    #[arg(help = "Exact WSO name (see `meetcal wsos`)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: String,

    #[arg(help = "Leave out the medals, which take the longest to count")]
    #[arg(long)]
    pub no_medals: bool,
}

pub async fn run_club(args: ClubTrendsArgs) -> Result<()> {
    run(Group::Club(&args.club), !args.no_medals).await
}

pub async fn run_wso(args: WsoTrendsArgs) -> Result<()> {
    run(Group::Wso(&args.wso), !args.no_medals).await
}

async fn run(group: Group<'_>, with_medals: bool) -> Result<()> {
    let mut fields = Map::new();
    fields.insert("medals".into(), with_medals.into());
    fields.insert("topLifters".into(), true.into());
    let answer: GroupYears = group
        .ask(
            functions::GROUP_YEARS,
            fields,
            "Reading the group's results on MeetCal",
        )
        .await?;
    let title = format!("{} — {}", group.label().to_uppercase(), group.name());
    output::emit(report(
        &title,
        &answer.years,
        &answer.top_lifters.unwrap_or_default(),
        with_medals,
    ));
    Ok(())
}

fn year_tables(years: &[GroupYear], with_medals: bool) -> (Table, Table) {
    let figures = [
        "Year",
        "Athletes",
        "Meets",
        "Results",
        "Make Rate",
        "Total Lifted",
        "Best Total",
        "Total PRs",
    ];
    let every_column = || figures.into_iter().chain(["Gold", "Silver", "Bronze"]);
    let mut shown = Table::new();
    if with_medals {
        shown.set_header(every_column());
    } else {
        shown.set_header(figures);
    }
    let mut data = Table::new();
    data.set_header(every_column());
    for year in years {
        let cells = [
            year.year.clone(),
            year.athletes.to_string(),
            year.meets.to_string(),
            year.results.to_string(),
            percent(Some(year.make_rate)),
            format!("{}kg", number(year.weight_lifted)),
            number(year.best_total),
            year.total_prs.to_string(),
        ];
        let medals = match year.medals {
            Some(won) => [won.gold, won.silver, won.bronze].map(|count| count.to_string()),
            None => [const { String::new() }; 3],
        };
        if with_medals {
            shown.add_row(cells.iter().chain(&medals));
        } else {
            shown.add_row(&cells);
        }
        data.add_row(cells.iter().chain(&medals));
    }
    (shown, data)
}

fn lifters_table(lifters: &[GroupLifter], date: fn(&str) -> String) -> Table {
    let mut table = Table::new();
    table.set_header(vec![
        "Rank".to_string(),
        "Athlete".to_string(),
        "Best Total".to_string(),
        "Division".to_string(),
        "Date".to_string(),
        format!("Best {SINCLAIR_LABEL}"),
        "Best Q-points".to_string(),
        "Results".to_string(),
        "First".to_string(),
        "Latest".to_string(),
    ]);
    for (rank, lifter) in (1..).zip(lifters) {
        table.add_row(vec![
            rank.to_string(),
            lifter.name.clone(),
            number(lifter.best_total),
            lifter.age.clone(),
            date(&lifter.date),
            points(lifter.best_sinclair),
            points(lifter.best_qpoints),
            lifter.results.to_string(),
            date(&lifter.first),
            date(&lifter.latest),
        ]);
    }
    table
}

pub(crate) fn report(
    title: &str,
    years: &[GroupYear],
    top_lifters: &[GroupLifter],
    with_medals: bool,
) -> Report {
    let (by_year, by_year_data) = year_tables(years, with_medals);
    Report::new()
        .titled(format!("TRENDS — {title}"))
        .headed_with_data("by_year", "BY YEAR", by_year, by_year_data)
        .headed_with_data(
            "top_lifters",
            "TOP LIFTERS (ALL TIME)",
            lifters_table(top_lifters, us_date),
            lifters_table(top_lifters, str::to_string),
        )
        .when_empty("No results found at meets where these athletes were registered.")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::types::group::Medals;

    pub(crate) fn year(label: &str, medals: Option<Medals>) -> GroupYear {
        GroupYear {
            year: label.to_string(),
            athletes: 2,
            meets: 1,
            results: 3,
            make_rate: 66.6,
            weight_lifted: 194.0,
            best_total: 180.0,
            total_prs: 1,
            medals,
            ..GroupYear::default()
        }
    }

    pub(crate) fn lifter(name: &str) -> GroupLifter {
        GroupLifter {
            name: name.to_string(),
            best_total: 194.0,
            age: "Open Women's 64kg".to_string(),
            date: "2026-03-01".to_string(),
            best_sinclair: Some(250.0),
            best_qpoints: None,
            results: 2,
            first: "2025-03-01".to_string(),
            latest: "2026-03-01".to_string(),
        }
    }

    #[test]
    fn medals_are_columns_only_when_counted_and_null_in_exports_when_not() {
        let won = Medals {
            gold: 1,
            silver: 0,
            bronze: 2,
        };
        let counted = report("CLUB — Test", &[year("2025", Some(won))], &[], true);
        let exported = counted.to_json();
        assert_eq!(exported["by_year"][0]["gold"], 1);
        assert_eq!(exported["by_year"][0]["silver"], 0);
        assert!(counted.to_text().contains("Gold"));

        let without = report("CLUB — Test", &[year("2025", None)], &[], false);
        let left_out = without.to_json();
        let keys = |row: &serde_json::Value| -> Vec<String> {
            row.as_object().unwrap().keys().cloned().collect()
        };
        assert_eq!(keys(&left_out["by_year"][0]), keys(&exported["by_year"][0]));
        assert_eq!(left_out["by_year"][0]["gold"], serde_json::Value::Null);
        assert_eq!(left_out["by_year"][0]["athletes"], 2);
        assert!(!without.to_text().contains("Gold"));
    }

    #[test]
    fn dates_read_as_words_in_the_table_and_as_dates_in_exports() {
        let trends = report("CLUB — Test", &[], &[lifter("Ada")], true);
        assert!(trends.to_text().contains("Mar 1, 2026"));
        assert_eq!(trends.to_json()["top_lifters"][0]["first"], "2025-03-01");
    }
}
