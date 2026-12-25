use anyhow::{Result, bail};
use clap::{Parser, ValueEnum};
use serde_json::{Map, Value};

use crate::types::leaderboard::{LeaderboardAnswer, LeaderboardRow};
use crate::utils::backend::{functions, premium_action};
use crate::utils::cell::Cell;
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::filters::{
    CATEGORY_HELP, DateRange, MAX_YEARS, category, spans_too_many_years, unknown_federation,
};
use crate::utils::format::us_date;
use crate::utils::groups::Group;
use crate::utils::output::{self, Report, Rows, column};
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

pub(crate) fn server_scope_problem(from: &str, to: &str, limit: u32) -> Option<String> {
    if spans_too_many_years(from, to) {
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

    #[command(flatten)]
    pub range: DateRange,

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

    #[arg(
        help = "Only athletes registered with this WSO at the meet; any range, any number of rows"
    )]
    #[arg(long, short = 'w', conflicts_with = "club", value_parser = crate::utils::filters::parse_name)]
    pub wso: Option<String>,

    #[arg(
        help = "Only athletes registered with this club at the meet; any range, any number of rows"
    )]
    #[arg(long, value_parser = crate::utils::filters::parse_name)]
    pub club: Option<String>,

    #[arg(help = "Include adaptive results")]
    #[arg(long)]
    pub adaptive: bool,

    #[arg(help = "Rows to show (at most 500 without --club or --wso)")]
    #[arg(long, short = 'n', default_value_t = 25, value_parser = clap::value_parser!(u32).range(1..))]
    pub limit: u32,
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
    let (from, to) = args.range.dates()?;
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
    let columns = [
        column("rank", "Rank"),
        column("athlete", "Athlete"),
        column("division", "Division"),
        column("bw", "BW"),
        column("snatch", "Snatch"),
        column("cj", "C&J"),
        column("total", "Total"),
        column("sinclair", SINCLAIR_LABEL),
        column("q_points", QPOINTS_LABEL),
        column("date", "Date"),
        column("meet", "Meet"),
    ];
    let rows = (1..).zip(ranked).map(|(rank, row)| {
        [
            Cell::count(rank),
            Cell::text(&row.name),
            Cell::text(&row.age),
            Cell::body_weight(row.body_weight),
            Cell::number(row.snatch_best),
            Cell::number(row.cj_best),
            Cell::number(row.total),
            Cell::points(row.sinclair),
            Cell::points(row.qpoints),
            Cell::date(&row.date),
            Cell::text(&row.meet),
        ]
    });
    Report::single("leaderboard", Rows::new(columns, rows))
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

    fn help() -> String {
        use clap::CommandFactory;
        let help = LeaderboardArgs::command().render_help().to_string();
        help.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn the_category_help_names_the_accepted_categories() {
        assert!(help().contains(CATEGORIES), "{}", help());
    }

    #[test]
    fn the_range_help_leaves_a_clubs_or_wsos_leaderboard_out_of_the_five_year_limit() {
        let limit = "less than five years after --from, except for a club's or WSO's leaderboard";
        assert!(help().contains(limit), "{}", help());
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
