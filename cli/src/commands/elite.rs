use anyhow::{Context, Result, bail};
use clap::builder::PossibleValue;
use clap::{Parser, ValueEnum};
use serde_json::json;

use crate::utils::backend::{actions, premium_action};
use crate::utils::cell::Cell;
use crate::utils::filters::{DateRange, MAX_YEARS, spans_too_many_years};
use crate::utils::format::{capitalized, us_date};
use crate::utils::names::{NameKind, not_found, registration_wsos};
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::progress::Progress;
use crate::utils::stats::SINCLAIR_WITH_COEFFICIENTS;
use meetcal_wire::answers::{EliteRow, RankingsByMethod};
use meetcal_wire::elite::{self, ByList, EliteList};
use meetcal_wire::names::fold;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Method(elite::Method);

const METHODS: [Method; 4] = [
    Method(elite::Method::PercentA),
    Method(elite::Method::Qpoints),
    Method(elite::Method::Qmasters),
    Method(elite::Method::Sinclair),
];

impl ValueEnum for Method {
    fn value_variants<'a>() -> &'a [Self] {
        &METHODS
    }

    fn to_possible_value(&self) -> Option<PossibleValue> {
        let (name, help) = described(self.0);
        Some(PossibleValue::new(name).help(help))
    }
}

fn described(method: elite::Method) -> (&'static str, &'static str) {
    match method {
        elite::Method::PercentA => (
            "percent-a",
            "Total as a percentage of the A standard (Masters: the Senior A standard)",
        ),
        elite::Method::Qpoints => (
            "qpoints",
            "Q-points (Overall: Masters by Q-masters, Youth left out)",
        ),
        elite::Method::Qmasters => ("qmasters", "Q-points times the Masters age factor"),
        elite::Method::Sinclair => ("sinclair", SINCLAIR_WITH_COEFFICIENTS),
    }
}

fn offered(list: EliteList) -> Vec<&'static str> {
    list.methods()
        .iter()
        .map(|method| described(*method).0)
        .collect()
}

#[derive(Parser)]
#[command(
    name = "elite",
    after_help = r#"Examples:
  meetcal elite Carolina
  meetcal elite Carolina --year 2025 --masters percent-a
  meetcal elite Florida --from 2025-07-01 --to 2026-06-30 --overall sinclair"#
)]
#[command(
    about = "A WSO's elite lists: its top 20 women and men Overall, Youth (17 and under), Junior (18-20), Senior (21-34) and Masters (35 and over), each list ranked by its own score",
    long_about = "A WSO's elite lists: its top 20 women and men Overall, Youth (17 and under), Junior (18-20), Senior (21-34) and Masters (35 and over), each list ranked by its own score.\n\nAn athlete is the WSO's when their most recent meet registration that names a WSO names it; every USA Weightlifting result of theirs in the range counts (adaptive included), at any meet. Their age group is their weightlifting age in the result's year. Each athlete appears once per list, by their best-scoring result.\n\nScores: --overall percent-a, sinclair or qpoints (default percent-a); --youth percent-a or sinclair (default percent-a); --junior and --senior percent-a, qpoints or sinclair (default percent-a); --masters qmasters, percent-a or sinclair (default qmasters). percent-a is the total as a percentage of the A standard for the class the bodyweight falls in today (Youth against Youth, Masters against Senior); Q-masters is Q-points times Huebner's 2025 age factor."
)]
pub struct EliteArgs {
    #[arg(help = "WSO, as registrations name it (see `meetcal wsos`)")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: String,

    #[command(flatten)]
    pub range: DateRange,

    #[arg(help = "Overall list's score: percent-a, sinclair or qpoints")]
    #[arg(long, value_enum)]
    pub overall: Option<Method>,

    #[arg(help = "Youth list's score: percent-a or sinclair")]
    #[arg(long, value_enum)]
    pub youth: Option<Method>,

    #[arg(help = "Junior list's score: percent-a, qpoints or sinclair")]
    #[arg(long, value_enum)]
    pub junior: Option<Method>,

    #[arg(help = "Senior list's score: percent-a, qpoints or sinclair")]
    #[arg(long, value_enum)]
    pub senior: Option<Method>,

    #[arg(help = "Masters list's score: qmasters, percent-a or sinclair")]
    #[arg(long, value_enum)]
    pub masters: Option<Method>,
}

impl EliteArgs {
    fn asked(&self, list: EliteList) -> Option<Method> {
        match list {
            EliteList::Overall => self.overall,
            EliteList::Youth => self.youth,
            EliteList::Junior => self.junior,
            EliteList::Senior => self.senior,
            EliteList::Masters => self.masters,
        }
    }
}

pub(crate) fn methods(
    asked: impl Fn(EliteList) -> Option<Method>,
) -> Result<ByList<elite::Method>> {
    let mut methods = ByList::each(EliteList::default_method);
    for list in EliteList::ALL {
        let Some(Method(method)) = asked(list) else {
            continue;
        };
        if !list.methods().contains(&method) {
            bail!(
                "--{} can be {}, not {}",
                list.key(),
                offered(list).join(", "),
                described(method).0
            );
        }
        methods.set(list, method);
    }
    Ok(methods)
}

pub fn scoring_options(key: &str) -> Option<Vec<&'static str>> {
    EliteList::ALL
        .into_iter()
        .find(|list| list.key() == key)
        .map(offered)
}

pub async fn run(args: EliteArgs) -> Result<()> {
    let methods = methods(|list| args.asked(list))?;
    let (from, to) = args.range.dates()?;
    if spans_too_many_years(&from, &to) {
        bail!("Elite lists cover less than {MAX_YEARS} years: narrow --from and --to");
    }

    let wsos = registration_wsos().await?;
    let wso = wsos
        .iter()
        .find(|name| name.as_str() == args.wso)
        .or_else(|| wsos.iter().find(|name| fold(name) == fold(&args.wso)))
        .cloned();
    let Some(wso) = wso else {
        let message = format!("No meet registrations found for WSO \"{}\"", args.wso);
        return Err(not_found(NameKind::Wso, &args.wso, message).await);
    };

    let mut progress = Progress::new("Ranking the WSO's athletes on MeetCal");
    progress.update("");
    let answer = premium_action(
        actions::WSO_ELITE,
        &json!({ "wso": wso, "from": from, "to": to }),
    )
    .await?;
    drop(progress);

    let title = format!(
        "WSO ELITE — {wso}, {} to {} ({} athletes)",
        us_date(&from),
        us_date(&to),
        answer.members
    );
    output::emit(
        report(&answer.rankings, &methods)?
            .titled(title)
            .when_empty("No results for the WSO's athletes in that range."),
    );
    Ok(())
}

pub(crate) fn report(
    rankings: &ByList<RankingsByMethod>,
    methods: &ByList<elite::Method>,
) -> Result<Report> {
    let mut report = Report::new();
    for (list, method, ranking) in rankings.shown(methods) {
        let method_label = list.method_label(method);
        let ranking = ranking.with_context(|| {
            format!(
                "MeetCal did not rank the {} list by {method_label}",
                list.label()
            )
        })?;
        for (gender, rows) in [("women", &ranking.women), ("men", &ranking.men)] {
            let heading = format!(
                "{} — {} ({method_label})",
                list.label().to_uppercase(),
                gender.to_uppercase(),
            );
            report = report.headed(
                &format!("{}_{gender}", list.key()),
                heading,
                elite_rows(rows, method),
            );
        }
    }
    Ok(report)
}

fn elite_rows(rows: &[EliteRow], method: elite::Method) -> Rows {
    let columns = [
        column("rank", "Rank"),
        column("athlete", "Athlete"),
        column("age", "Age"),
        column("group", "Group"),
        column("division", "Division"),
        column("bw", "BW"),
        column("snatch", "Snatch"),
        column("cj", "C&J"),
        column("total", "Total"),
        column("score", "Score"),
        column("class", "Class"),
        column("a_standard", "A Standard"),
        column("date", "Date"),
        column("meet", "Meet"),
    ];
    let cells = (1..).zip(rows).map(|(rank, row)| {
        [
            Cell::count(rank),
            Cell::text(&row.name),
            Cell::count(row.age),
            Cell::text(capitalized(&row.group)),
            Cell::text(&row.division),
            Cell::body_weight(row.body_weight),
            Cell::number(row.snatch_best),
            Cell::number(row.cj_best),
            Cell::number(row.total),
            Cell::number(row.score).shown_as(method.score(row.score)),
            Cell::weight_class(row.weight_class.as_deref().unwrap_or_default()),
            Cell::optional(row.standard_a),
            Cell::date(&row.date),
            Cell::text(&row.meet),
        ]
    });
    Rows::new(columns, cells)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use meetcal_wire::answers::EliteRanking;

    #[test]
    fn defaults_each_list_and_refuses_a_method_it_does_not_offer() {
        let asked = |args: &[&str]| {
            let args = EliteArgs::parse_from([&["elite", "Carolina"], args].concat());
            methods(|list| args.asked(list))
        };
        let defaults = ByList::each(EliteList::default_method);
        assert_eq!(asked(&[]).unwrap(), defaults);
        let chosen = asked(&["--overall", "qpoints", "--masters", "sinclair"]).unwrap();
        assert_eq!(chosen.overall, elite::Method::Qpoints);
        assert_eq!(chosen.masters, elite::Method::Sinclair);
        assert_eq!(chosen.senior, defaults.senior);
        let error = asked(&["--youth", "qpoints"]).unwrap_err();
        assert_eq!(
            error.to_string(),
            "--youth can be percent-a, sinclair, not qpoints"
        );
        assert!(asked(&["--senior", "qmasters"]).is_err());
    }

    #[test]
    fn every_method_can_be_typed() {
        assert_eq!(METHODS.map(|method| method.0), elite::Method::ALL);
        assert_eq!(
            scoring_options("masters").unwrap(),
            ["qmasters", "percent-a", "sinclair"]
        );
        assert_eq!(scoring_options("wso"), None);
    }

    fn rankings(ranking: impl Fn() -> EliteRanking) -> ByList<RankingsByMethod> {
        ByList::each(|list| {
            let ranked = list.methods().iter().map(|method| (*method, ranking()));
            ranked.collect()
        })
    }

    pub(crate) fn empty_report() -> Report {
        report(
            &rankings(EliteRanking::default),
            &ByList::each(EliteList::default_method),
        )
        .unwrap()
    }

    fn row(name: &str, class: &str, score: f64) -> EliteRow {
        EliteRow {
            name: name.into(),
            date: "2025-03-01".into(),
            meet: "Meet".into(),
            division: "Open Women's 63kg".into(),
            group: "senior".into(),
            age: 26,
            body_weight: 62.0,
            snatch_best: 90.0,
            cj_best: 110.0,
            total: 200.0,
            score,
            weight_class: Some(class.into()),
            standard_a: Some(200.0),
        }
    }

    #[test]
    fn exports_every_list_and_gender_with_fixed_columns() {
        let rankings = rankings(|| EliteRanking {
            men: vec![],
            women: vec![row("Ada", "63kg", 98.25), row("Bea", "+87", 90.0)],
        });
        let report = report(&rankings, &ByList::each(EliteList::default_method)).unwrap();
        let exported = report.to_json();
        assert_eq!(exported["overall_women"][0]["athlete"], "Ada");
        assert_eq!(exported["overall_women"][0]["score"], 98.25);
        assert_eq!(exported["overall_women"][0]["age"], 26);
        assert_eq!(exported["overall_women"][0]["date"], "2025-03-01");
        assert_eq!(exported["senior_women"][0]["class"], "63kg");
        assert_eq!(exported["senior_women"][1]["class"], "87+kg");
        let shown = report.to_text();
        assert!(shown.contains("MASTERS — WOMEN (Q-masters)"));
        assert!(shown.contains("OVERALL — WOMEN (% of A Standard)"));
        assert!(shown.contains("| 87+kg "));
        assert!(shown.contains("90.0%"));
    }

    #[test]
    fn a_list_the_server_did_not_rank_is_an_error_not_an_empty_list() {
        let unranked = ByList::each(|_| RankingsByMethod::default());
        let error = report(&unranked, &ByList::each(EliteList::default_method))
            .err()
            .unwrap();
        assert_eq!(
            error.to_string(),
            "MeetCal did not rank the Overall list by % of A Standard"
        );
    }
}
