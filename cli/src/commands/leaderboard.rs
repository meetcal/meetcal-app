use anyhow::{Result, bail};
use clap::{Parser, ValueEnum};
use comfy_table::Table;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::commands::wrapped::current_year;
use crate::utils::backend::{functions, premium_action};
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::filters::{
    CATEGORY_HELP, category, parse_date, plus_years, unknown_federation, year_range,
};
use crate::utils::format::{display_body_weight, number, points, us_date};
use crate::utils::groups::Group;
use crate::utils::output::{self, Report};
use crate::utils::progress::Progress;
use crate::utils::stats::{Gender, QPOINTS_LABEL, SINCLAIR_LABEL, SINCLAIR_WITH_COEFFICIENTS};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, ValueEnum)]
pub enum Metric {
    #[default]
    Total,
    Snatch,
    Cj,
    Sinclair,
    #[value(help = "Q-points (juniors, seniors and Masters; youth divisions have none)")]
    Qpoints,
}

impl Metric {
    pub(crate) fn server_name(self) -> &'static str {
        match self {
            Metric::Total => "total",
            Metric::Snatch => "snatch",
            Metric::Cj => "cj",
            Metric::Sinclair => "sinclair",
            Metric::Qpoints => "qpoints",
        }
    }
}

pub(crate) const MAX_LIMIT: u32 = 500;

pub(crate) const MAX_YEARS: i32 = 5;

pub(crate) fn server_scope_problem(from: &str, to: &str, limit: u32) -> Option<String> {
    if to >= plus_years(from, MAX_YEARS).as_str() {
        return Some(format!(
            "A leaderboard of every athlete covers less than {MAX_YEARS} years: narrow --from and \
             --to (--club and --wso leaderboards have no such limit)"
        ));
    }
    (limit > MAX_LIMIT).then(|| {
        format!(
            "A leaderboard of every athlete shows at most {MAX_LIMIT} rows (--club and --wso \
             leaderboards have no such limit)"
        )
    })
}

#[derive(Parser)]
#[command(
    name = "leaderboard",
    after_help = r#"Examples:
  meetcal leaderboard --by sinclair --gender women
  meetcal leaderboard --year 2025 --by snatch --category "Masters 45"
  meetcal leaderboard --wso Florida --by total --limit 10"#
)]
#[command(
    about = "Rank athletes by their best total, snatch, clean & jerk, Sinclair or Q-points over a year or date range, across every class, filtered by gender, age category, division, federation, WSO or club",
    long_about = "Rank athletes by their best total, snatch, clean & jerk, Sinclair or Q-points over a year or date range, across every class, filtered by gender, age category, division, federation, WSO or club.\n\nWithout --club or --wso, MeetCal ranks every athlete on its servers (a range of under five years) and answers the top rows. Source errors are left out: totals that are not the snatch plus clean & jerk, typo'd attempts (633 for 63) and lifts over the world records. Sinclair is not computed for impossible bodyweights.\n\nSinclair and Q-points score men and women on separate scales, so --by sinclair and --by qpoints need --gender. British Weightlifting (BWL) and Weightlifting Canada (WCH) results are left out unless --federation names one of them."
)]
pub struct LeaderboardArgs {
    #[arg(help = "What to rank by")]
    #[arg(long, short = 'b', value_enum, default_value_t = Metric::Total)]
    pub by: Metric,

    #[arg(help = "Calendar year (defaults to the current year; ignored with --from)")]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: Option<i32>,

    #[arg(help = "Start of the range, YYYY-MM-DD (with --to)")]
    #[arg(long, requires = "to", value_parser = parse_date)]
    pub from: Option<String>,

    #[arg(
        help = "End of the range, YYYY-MM-DD (with --from); less than five years after --from without --club or --wso"
    )]
    #[arg(long, requires = "from", value_parser = parse_date)]
    pub to: Option<String>,

    #[arg(help = "Men or Women")]
    #[arg(long, short = 'g', value_parser = crate::utils::filters::parse_gender)]
    pub gender: Option<Gender>,

    #[arg(help = CATEGORY_HELP)]
    #[arg(long, short = 'a', short_alias = 'c')]
    pub category: Option<String>,

    #[arg(help = "Only divisions containing this text, e.g. \"89kg\" or \"Masters (45-49)\"")]
    #[arg(long, short = 'd')]
    pub division: Option<String>,

    #[arg(
        help = "Only this federation, e.g. USAW, USAMW, BWL or WCH (default: every federation but BWL and WCH)"
    )]
    #[arg(long, short = 'f')]
    pub federation: Option<String>,

    #[arg(help = "Only athletes registered with this WSO at the meet")]
    #[arg(long, short = 'w', conflicts_with = "club", value_parser = crate::utils::filters::parse_name)]
    pub wso: Option<String>,

    #[arg(help = "Only athletes registered with this club at the meet")]
    #[arg(long, value_parser = crate::utils::filters::parse_name)]
    pub club: Option<String>,

    #[arg(help = "Include adaptive results")]
    #[arg(long)]
    pub adaptive: bool,

    #[arg(help = "Rows to show (at most 500 without --club or --wso)")]
    #[arg(long, short = 'n', default_value_t = 25, value_parser = clap::value_parser!(u32).range(1..))]
    pub limit: u32,
}

pub(crate) fn range(year: Option<i32>, from: Option<&str>, to: Option<&str>) -> (String, String) {
    match (from, to) {
        (Some(from), Some(to)) => (from.trim().to_string(), to.trim().to_string()),
        _ => year_range(year.unwrap_or_else(current_year)),
    }
}

#[derive(Debug, Default)]
pub(crate) struct Filters {
    pub(crate) gender: Option<Gender>,
    pub(crate) category: Option<String>,
    pub(crate) division: Option<String>,
    pub(crate) federation: Option<String>,
    pub(crate) adaptive: bool,
}

impl Filters {
    fn arguments(&self, fields: &mut Map<String, Value>) {
        if let Some(gender) = self.gender {
            fields.insert("gender".into(), gender.label().into());
        }
        for (name, value) in [
            ("category", &self.category),
            ("division", &self.division),
            ("federation", &self.federation),
        ] {
            if let Some(value) = value {
                fields.insert(name.into(), value.trim().into());
            }
        }
        if self.adaptive {
            fields.insert("adaptive".into(), true.into());
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct LeaderboardRow {
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) meet: String,
    pub(crate) age: String,
    pub(crate) federation: String,
    pub(crate) body_weight: f64,
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total: f64,
    pub(crate) sinclair: Option<f64>,
    pub(crate) qpoints: Option<f64>,
    pub(crate) value: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LeaderboardAnswer {
    pub(crate) rows: Vec<LeaderboardRow>,
    pub(crate) federations: Vec<String>,
}

pub(crate) fn leaderboard_arguments(
    from: &str,
    to: &str,
    metric: Metric,
    filters: &Filters,
    limit: u32,
) -> Map<String, Value> {
    let mut fields = Map::new();
    fields.insert("from".into(), from.into());
    fields.insert("to".into(), to.into());
    fields.insert("by".into(), metric.server_name().into());
    filters.arguments(&mut fields);
    fields.insert("limit".into(), limit.into());
    fields
}

const RANKING_LABEL: &str = "Ranking results on MeetCal";

fn scope_of(group: Group<'_>) -> String {
    match group {
        Group::Club(club) => format!("club {club}"),
        Group::Wso(wso) => format!("WSO {wso}"),
    }
}

pub async fn run(args: LeaderboardArgs) -> Result<()> {
    let (from, to) = range(args.year, args.from.as_deref(), args.to.as_deref());
    if to < from {
        bail!("--to must not be before --from");
    }
    let gender = args.gender;
    if gender.is_none() && matches!(args.by, Metric::Sinclair | Metric::Qpoints) {
        bail!(
            "Sinclair and Q-points score men and women on separate scales: add --gender men or --gender women"
        );
    }
    let filters = Filters {
        gender,
        category: args.category.as_deref().map(category).transpose()?,
        division: args.division.clone(),
        federation: args.federation.clone(),
        adaptive: args.adaptive,
    };

    let group = args
        .club
        .as_deref()
        .map(Group::Club)
        .or(args.wso.as_deref().map(Group::Wso));
    let fields = leaderboard_arguments(&from, &to, args.by, &filters, args.limit);
    let (scope, LeaderboardAnswer { rows, federations }) = match group {
        Some(group) => {
            let answer = group
                .ask(functions::LEADERBOARD, fields, RANKING_LABEL)
                .await?;
            (scope_of(group), answer)
        }
        None => {
            if let Some(problem) = server_scope_problem(&from, &to, args.limit) {
                bail!(problem);
            }
            let mut progress = Progress::new(RANKING_LABEL);
            progress.update("");
            let answer = premium_action(functions::LEADERBOARD, &Value::Object(fields)).await?;
            drop(progress);
            ("all athletes".to_string(), answer)
        }
    };
    let scope = match &args.federation {
        Some(federation) => format!("{scope}, federation {}", federation.trim()),
        None => format!(
            "{scope}, {} results left out",
            HIDDEN_FEDERATIONS.join(" and ")
        ),
    };

    if let Some(error) = unknown_federation(
        args.federation.as_deref(),
        federations.iter().map(String::as_str),
    ) {
        return Err(error);
    }
    let metric = match args.by {
        Metric::Total => "total",
        Metric::Snatch => "snatch",
        Metric::Cj => "clean & jerk",
        Metric::Sinclair => SINCLAIR_WITH_COEFFICIENTS,
        Metric::Qpoints => "Q-points",
    };
    let title = format!(
        "LEADERBOARD — best {metric}, {} to {}, {scope}",
        us_date(&from),
        us_date(&to)
    );
    output::emit(
        report(&rows)
            .titled(title)
            .when_empty("No results match those filters."),
    );
    Ok(())
}

pub(crate) fn report(ranked: &[LeaderboardRow]) -> Report {
    Report::new().table_with_data(
        "leaderboard",
        table(ranked, us_date),
        table(ranked, str::to_string),
    )
}

pub(crate) fn table(ranked: &[LeaderboardRow], date: fn(&str) -> String) -> Table {
    let mut table = Table::new();
    table.set_header(vec![
        "Rank",
        "Athlete",
        "Division",
        "BW",
        "Snatch",
        "C&J",
        "Total",
        SINCLAIR_LABEL,
        QPOINTS_LABEL,
        "Date",
        "Meet",
    ]);
    for (rank, row) in (1..).zip(ranked) {
        table.add_row(vec![
            rank.to_string(),
            row.name.clone(),
            row.age.clone(),
            display_body_weight(row.body_weight),
            number(row.snatch_best),
            number(row.cj_best),
            number(row.total),
            points(row.sinclair),
            points(row.qpoints),
            date(&row.date),
            row.meet.clone(),
        ]);
    }
    table
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::filters::CATEGORIES;

    #[test]
    fn the_age_category_is_dash_a_and_the_old_dash_c_still_works_unlisted() {
        use clap::CommandFactory;
        let args = LeaderboardArgs::parse_from(["leaderboard", "-c", "Junior"]);
        assert_eq!(args.category.as_deref(), Some("Junior"));
        let help = LeaderboardArgs::command().render_help().to_string();
        assert!(help.contains("-a, --category"), "{help}");
        assert!(!help.contains("-c,"), "{help}");
    }

    #[test]
    fn the_category_help_names_the_accepted_categories() {
        use clap::CommandFactory;
        let help = LeaderboardArgs::command()
            .render_help()
            .to_string()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert!(help.contains(CATEGORIES), "{help}");
    }

    #[test]
    fn range_defaults_to_a_year() {
        assert_eq!(
            range(Some(2025), None, None),
            ("2025-01-01".into(), "2025-12-31".into())
        );
        assert_eq!(
            range(Some(2025), Some("2024-06-01"), Some("2024-06-30")),
            ("2024-06-01".into(), "2024-06-30".into())
        );
    }

    #[test]
    fn the_servers_range_and_limit_are_checked_before_asking() {
        assert_eq!(server_scope_problem("2021-01-01", "2025-12-31", 500), None);
        assert_eq!(server_scope_problem("2020-02-29", "2025-02-28", 25), None);
        let long = server_scope_problem("2021-01-01", "2026-01-01", 25).unwrap();
        assert!(
            long.contains("less than 5 years") && long.contains("--club"),
            "{long}"
        );
        let many = server_scope_problem("2025-01-01", "2025-12-31", 501).unwrap();
        assert!(
            many.contains("at most 500") && many.contains("--wso"),
            "{many}"
        );
        assert_eq!(plus_years("2020-02-29", 5), "2025-02-29");
    }

    #[test]
    fn the_server_gets_the_filters_given_and_no_others() {
        let filters = Filters {
            gender: Some(Gender::Women),
            category: Some("Masters 45".into()),
            federation: Some(" bwl ".into()),
            ..Filters::default()
        };
        assert_eq!(
            Value::Object(leaderboard_arguments(
                "2025-01-01",
                "2025-12-31",
                Metric::Sinclair,
                &filters,
                25
            )),
            serde_json::json!({
                "from": "2025-01-01",
                "to": "2025-12-31",
                "by": "sinclair",
                "gender": "Women",
                "category": "Masters 45",
                "federation": "bwl",
                "limit": 25,
            })
        );
        let adaptive = Filters {
            adaptive: true,
            division: Some("89kg".into()),
            ..Filters::default()
        };
        assert_eq!(
            Value::Object(leaderboard_arguments(
                "2025-01-01",
                "2025-12-31",
                Metric::Cj,
                &adaptive,
                500
            )),
            serde_json::json!({
                "from": "2025-01-01",
                "to": "2025-12-31",
                "by": "cj",
                "division": "89kg",
                "adaptive": true,
                "limit": 500,
            })
        );
    }
}
