use anyhow::Result;
use clap::Parser;

use crate::utils::backend::{NoArgs, queries, query};
use crate::utils::cell::Cell;
use crate::utils::filters::{Criterion, gender_as_matched, narrow};
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::stats::Gender;
use meetcal_wire::answers::IntlRanking;

#[derive(Parser)]
#[command(
    name = "intl-rankings",
    after_help = r#"Examples:
  meetcal intl-rankings --age Senior --gender Men --meet Worlds"#
)]
#[command(about = "Search for International Rankings for a given age, meet, and gender")]
pub struct IntlRankingsArgs {
    #[arg(help = "Age group: U15, U17, Youth, Junior, University, or Senior")]
    #[arg(long, short = 'a', value_parser = crate::utils::filters::parse_name)]
    pub age: String,

    #[arg(help = "Gender: Men or Women (m, f, male and female work too)")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Gender,

    #[arg(help = "Meet to search for")]
    #[arg(long, short = 'm', value_parser = crate::utils::filters::parse_name)]
    pub meet: String,
}

pub async fn run(args: IntlRankingsArgs) -> Result<()> {
    let rankings: Vec<IntlRanking> = query(queries::INTL_RANKINGS, &NoArgs {}).await?;
    let matching = narrow(
        "international rankings",
        rankings,
        &criteria(&args.age, args.gender, &args.meet),
    )?;

    output::emit(report(matching));

    Ok(())
}

fn criteria<'a>(age: &'a str, gender: Gender, meet: &'a str) -> [Criterion<'a, IntlRanking>; 3] {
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
            option: "--meet",
            wanted: meet,
            of: |row| &row.meet,
        },
    ]
}

pub(crate) fn report(rankings: Vec<IntlRanking>) -> Report {
    let columns = [
        column("rank", "Rank"),
        column("name", "Name"),
        column("class", "Class"),
        column("percent_a", "Percent A"),
        column("total", "Total"),
    ];
    let rows = best_first(rankings).into_iter().map(|row| {
        [
            Cell::number(row.ranking),
            Cell::text(row.name),
            Cell::weight_class(&row.weight_class),
            Cell::number(row.percent_a).shown_as(row.percent_a.to_string()),
            Cell::number(row.total),
        ]
    });
    Report::single("intl_rankings", Rows::new(columns, rows))
}

pub(crate) fn best_first(mut rows: Vec<IntlRanking>) -> Vec<IntlRanking> {
    rows.sort_by(|a, b| a.ranking.total_cmp(&b.ranking));
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ranked(ranking: f64, name: &str) -> IntlRanking {
        IntlRanking {
            ranking,
            name: name.into(),
            weight_class: "88".into(),
            percent_a: 95.0,
            total: 349.0,
            meet: "Worlds".into(),
            gender: "Men".into(),
            age_category: "Senior".into(),
        }
    }

    #[test]
    fn classes_show_with_their_unit() {
        let mut open = ranked(2.0, "Open");
        open.weight_class = "110+".into();
        let report = report(vec![ranked(1.0, "Eighty-eight"), open]);
        let json = report.to_json();
        assert_eq!(json[0]["class"], "88kg");
        assert_eq!(json[1]["class"], "110+kg");
        assert!(report.to_text().contains("| 110+kg "));
    }

    #[test]
    fn rank_one_comes_first() {
        let rows = best_first(vec![
            ranked(10.0, "Ten"),
            ranked(9.0, "Nine"),
            ranked(1.0, "One"),
        ]);
        let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
        assert_eq!(names, ["One", "Nine", "Ten"]);
    }

    #[test]
    fn rankings_match_ignoring_case_and_space_and_a_miss_names_the_filter_at_fault() {
        let selected = |age: &str, gender: Gender, meet: &str| {
            narrow(
                "international rankings",
                vec![ranked(1.0, "One"), ranked(2.0, "Two")],
                &criteria(age, gender, meet),
            )
        };
        let matched = selected(" senior", Gender::Men, "worlds ").unwrap();
        assert_eq!(matched.len(), 2);
        let error = selected("Senior", Gender::Women, "Worlds")
            .expect_err("matched nothing")
            .to_string();
        assert_eq!(
            error,
            "No international rankings for --gender \"Women\" with --age Senior. Try one of: Men"
        );
        let error = selected("Senior", Gender::Men, "World")
            .expect_err("matched nothing")
            .to_string();
        assert_eq!(
            error,
            "No international rankings for --meet \"World\" with --age Senior --gender Men. Try \
             one of: Worlds"
        );
    }
}
