use anyhow::{Result, bail};
use clap::Parser;

use chrono::Utc;

use crate::utils::athletes::{LifterPick, history};
use crate::utils::backend::{NoArgs, queries, query};
use crate::utils::bests::{YEAR_BESTS_YEARS, cutoff_date};
use crate::utils::cell::Cell;
use crate::utils::federations::is_hidden_federation;
use crate::utils::filters;
use crate::utils::format::{NO_VALUE, number, us_date};
use crate::utils::output::{self, Report, Rows, column};
use crate::utils::stats::{
    Division, Gender, Lift, PLAUSIBLE_BODY_WEIGHT, chronological, only_unresolved, valid_lift,
    valid_total,
};
use meetcal_wire::answers::LiftingResult;
use meetcal_wire::answers::{QualifyingTotal, Standard};
use meetcal_wire::weight_class::WeightClass;

#[derive(Parser)]
#[command(
    name = "qualify",
    after_help = r#"Examples:
  meetcal qualify "Brandon Victorian"
  meetcal qualify "Brandon Victorian" --class 94"#
)]
#[command(
    about = "Show how far an athlete's best lifts over the past year are from the USAW A/B standards and each event's qualifying total in their class",
    long_about = "Show how far an athlete's best lifts over the past year are from the USAW A/B standards and each event's qualifying total in their class.\n\nThe athlete's gender, age category and weight class come from their latest result; override them with --category and --class. A class retired when USA Weightlifting adopted the IWF's classes on Aug 1, 2026 is checked as the lightest current class holding the result's bodyweight. Only lifts made at or under the class's bodyweight limit count: a total made in a heavier class does not qualify for a lighter one."
)]
pub struct QualifyArgs {
    #[arg(help = "Exact athlete name")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub name: String,

    #[arg(help = "Weight class to check, e.g. 89 or 110+ (defaults to the latest result's)")]
    #[arg(long, short = 'c')]
    pub class: Option<String>,

    #[arg(
        help = "Age category to check, e.g. Senior, Junior, U17, U15 or Masters 40 (defaults to the latest result's; Senior standards are always shown too)"
    )]
    #[arg(long, short = 'a')]
    pub category: Option<String>,

    #[command(flatten)]
    pub pick: LifterPick,
}

pub(crate) const CLASS_CHANGE: &str = "2026-08-01";
const fn up_to(kilograms: f64) -> WeightClass {
    WeightClass::up_to(kilograms)
}

const fn over(kilograms: f64) -> WeightClass {
    WeightClass::over(kilograms)
}

pub(crate) const SENIOR_MEN: &[WeightClass] = &[
    up_to(60.0),
    up_to(65.0),
    up_to(70.0),
    up_to(75.0),
    up_to(85.0),
    up_to(95.0),
    up_to(110.0),
    over(110.0),
];
pub(crate) const SENIOR_WOMEN: &[WeightClass] = &[
    up_to(49.0),
    up_to(53.0),
    up_to(57.0),
    up_to(61.0),
    up_to(69.0),
    up_to(77.0),
    up_to(86.0),
    over(86.0),
];
pub(crate) const U17_MEN: &[WeightClass] = &[
    up_to(55.0),
    up_to(60.0),
    up_to(65.0),
    up_to(70.0),
    up_to(75.0),
    up_to(85.0),
    up_to(95.0),
    over(95.0),
];
pub(crate) const U17_WOMEN: &[WeightClass] = &[
    up_to(45.0),
    up_to(49.0),
    up_to(53.0),
    up_to(57.0),
    up_to(61.0),
    up_to(69.0),
    up_to(77.0),
    over(77.0),
];
pub(crate) const U15_MEN: &[WeightClass] = &[
    up_to(50.0),
    up_to(55.0),
    up_to(60.0),
    up_to(65.0),
    up_to(70.0),
    up_to(75.0),
    up_to(85.0),
    up_to(95.0),
    over(95.0),
];
pub(crate) const U15_WOMEN: &[WeightClass] = &[
    up_to(45.0),
    up_to(49.0),
    up_to(53.0),
    up_to(57.0),
    up_to(61.0),
    up_to(69.0),
    up_to(77.0),
    over(77.0),
];

fn current_classes(gender: Gender, category: Option<&str>) -> Option<&'static [WeightClass]> {
    let is = |name: &str| category.is_some_and(|category| category.eq_ignore_ascii_case(name));
    if is("U13") || is("U11") {
        return None;
    }
    Some(match gender {
        Gender::Men if is("U15") => U15_MEN,
        Gender::Women if is("U15") => U15_WOMEN,
        Gender::Men if is("U17") => U17_MEN,
        Gender::Women if is("U17") => U17_WOMEN,
        Gender::Men => SENIOR_MEN,
        Gender::Women => SENIOR_WOMEN,
    })
}

fn class_for(body_weight: f64, classes: &[WeightClass]) -> Option<WeightClass> {
    classes
        .iter()
        .copied()
        .find(|class| class.limit() >= body_weight)
}

pub(crate) fn bests_within(rows: &[LiftingResult], cutoff: &str, limit: f64) -> (f64, f64, f64) {
    rows.iter()
        .filter(|row| !row.identity_conflict && !is_hidden_federation(&row.federation))
        .filter(|row| row.date.as_str() >= cutoff)
        .filter(|row| {
            limit.is_infinite()
                || (PLAUSIBLE_BODY_WEIGHT.contains(&row.body_weight) && row.body_weight <= limit)
        })
        .fold((0.0, 0.0, 0.0), |(snatch, cj, total), row| {
            (
                snatch.max(valid_lift(row, Lift::Snatch).unwrap_or(0.0)),
                cj.max(valid_lift(row, Lift::CleanAndJerk).unwrap_or(0.0)),
                total.max(valid_total(row).unwrap_or(0.0)),
            )
        })
}

#[derive(Debug, PartialEq)]
pub(crate) struct Target {
    pub(crate) gender: Gender,
    pub(crate) categories: Vec<String>,
    pub(crate) class: WeightClass,
    pub(crate) retired: Option<WeightClass>,
}

fn usa_results(rows: Vec<LiftingResult>) -> Vec<LiftingResult> {
    rows.into_iter()
        .filter(|row| !is_hidden_federation(&row.federation))
        .collect()
}

pub async fn run(args: QualifyArgs) -> Result<()> {
    let (athlete, standards, totals) = tokio::try_join!(
        history(&args.name, &args.pick),
        query::<Vec<Standard>, _>(queries::STANDARDS, &NoArgs {}),
        query::<Vec<QualifyingTotal>, _>(queries::QUALIFYING_TOTALS, &NoArgs {}),
    )?;
    let rows = usa_results(athlete.rows);
    let Some(latest) = chronological(&rows).last().copied() else {
        if !rows.is_empty() {
            bail!(only_unresolved(&args.name));
        }
        bail!(
            "\"{}\" has no USA Weightlifting results: qualify checks USAW standards and qualifying totals",
            args.name
        );
    };
    let division = Division::parse(&latest.age);
    let target = target(
        &division,
        latest.body_weight,
        args.category.as_deref(),
        args.class.as_deref(),
    )?;

    let cutoff = cutoff_date(Utc::now().date_naive(), YEAR_BESTS_YEARS);
    let limit = target.class.limit();
    let (snatch, cj, total) = bests_within(&rows, &cutoff, limit);

    output::emit(report(
        latest,
        &target,
        (snatch, cj, total),
        &standards,
        &totals,
    ));
    Ok(())
}

pub(crate) fn report(
    latest: &LiftingResult,
    target: &Target,
    (snatch, cj, total): (f64, f64, f64),
    standards: &[Standard],
    totals: &[QualifyingTotal],
) -> Report {
    let name = latest.name.clone();
    let limit = target.class.limit();
    let class = target.class;
    let counted = if limit.is_infinite() {
        "Any bodyweight".to_string()
    } else {
        format!("Bodyweight at or under {class}kg")
    };
    let note = target.retired.map(|old| {
        format!(
            "Checked as {class}kg: the {old}kg class was retired on {}",
            us_date(CLASS_CHANGE)
        )
    });
    let athlete = Rows::one(
        [
            column("athlete", "Athlete"),
            column("latest_division", "Latest Division"),
            column("checked_as", "Checked As"),
            column("past_year_snatch", "Past-Year Snatch"),
            column("past_year_cj", "Past-Year C&J"),
            column("past_year_total", "Past-Year Total"),
            column("counted_results", "Counted Results"),
            column("note", "Note"),
        ],
        [
            Cell::text(&name),
            Cell::text(&latest.age),
            Cell::text(format!(
                "{} {} {class}kg",
                target.gender.label(),
                target.categories.join(" / ")
            )),
            Cell::number(snatch),
            Cell::number(cj),
            Cell::number(total),
            Cell::text(counted),
            Cell::text(note.unwrap_or_default()),
        ],
    );

    Report::new()
        .titled(format!("QUALIFYING — {name}"))
        .table("athlete", athlete)
        .headed(
            "standards",
            "USAW A/B STANDARDS",
            standards_table(standards, target, total),
        )
        .headed(
            "qualifying_totals",
            "QUALIFYING TOTALS",
            totals_table(totals, target, total),
        )
}

pub(crate) fn target(
    division: &Division,
    body_weight: f64,
    category: Option<&str>,
    class: Option<&str>,
) -> Result<Target> {
    let Some(gender) = division.gender else {
        bail!("Could not tell the gender from the latest result's division");
    };
    let primary = match category {
        Some(category) => Some(filters::category(category)?),
        None => division.category.clone(),
    };
    let (class, retired) = match class {
        Some(class) => match WeightClass::parse(class) {
            Some(class) => (class, None),
            None => bail!(
                "Weight class (--class, -c) must look like 89 or 110+, not \"{class}\"; \
                 the age category is --category (-a)"
            ),
        },
        None => match division.weight_class {
            Some(class) => match current_classes(gender, primary.as_deref()) {
                Some(current) if !current.contains(&class) => {
                    match class_for(body_weight, current)
                        .filter(|_| PLAUSIBLE_BODY_WEIGHT.contains(&body_weight))
                    {
                        Some(replacement) => (replacement, Some(class)),
                        None => (class, None),
                    }
                }
                _ => (class, None),
            },
            None => bail!("Could not tell the weight class from the latest result; pass --class"),
        },
    };
    let mut categories: Vec<String> = primary.into_iter().collect();
    if !categories.iter().any(|c| c.eq_ignore_ascii_case("Senior")) {
        categories.push("Senior".into());
    }
    Ok(Target {
        gender,
        categories,
        class,
        retired,
    })
}

fn standards_category(category: &str) -> &str {
    if category.eq_ignore_ascii_case("U17") {
        "Youth"
    } else {
        category
    }
}

fn gap_cells(needed: f64, best: f64) -> [Cell; 2] {
    if needed <= 0.0 {
        return [
            Cell::missing().shown_as(NO_VALUE),
            Cell::text("No standard"),
        ];
    }
    let gap = needed - best;
    let status = if gap <= 0.0 {
        "Met".to_string()
    } else {
        format!("{} to go", number(gap))
    };
    [Cell::number(needed), Cell::text(status)]
}

pub(crate) fn standards_table(standards: &[Standard], target: &Target, total: f64) -> Rows {
    let columns = [
        column("category", "Category"),
        column("level", "Level"),
        column("needed_total", "Needed Total"),
        column("status", "Status"),
    ];
    let of_category = |category: &String| {
        let wanted = standards_category(category);
        standards.iter().find(|standard| {
            standard.age_category.eq_ignore_ascii_case(wanted)
                && filters::is_gender(&standard.gender, target.gender)
                && WeightClass::parse(&standard.weight_class) == Some(target.class)
        })
    };
    let rows = target.categories.iter().flat_map(|category| {
        let standard = of_category(category);
        let levels = [
            ("A", standard.map(|standard| standard.standard_a)),
            ("B", standard.and_then(|standard| standard.standard_b)),
        ];
        levels.into_iter().filter_map(move |(level, needed)| {
            let [needed, status] = gap_cells(needed?, total);
            Some([Cell::text(category), Cell::text(level), needed, status])
        })
    });
    Rows::new(columns, rows)
}

pub(crate) fn totals_table(totals: &[QualifyingTotal], target: &Target, total: f64) -> Rows {
    let mut matching: Vec<&QualifyingTotal> = totals
        .iter()
        .filter(|t| {
            target
                .categories
                .iter()
                .any(|c| t.age_category.eq_ignore_ascii_case(c))
                && filters::is_gender(&t.gender, target.gender)
                && WeightClass::parse(&t.weight_class) == Some(target.class)
        })
        .collect();
    matching.sort_by(|a, b| {
        a.event_name
            .cmp(&b.event_name)
            .then(a.age_category.cmp(&b.age_category))
    });
    let no_event = matching.is_empty().then(|| {
        [
            Cell::missing().shown_as(NO_VALUE),
            Cell::text(target.categories.join(" / ")),
            Cell::missing().shown_as(NO_VALUE),
            Cell::text(format!(
                "No event lists a {}kg total for this category",
                target.class
            )),
        ]
    });
    let rows = matching.into_iter().map(|t| {
        let [needed, status] = gap_cells(t.qualifying_total, total);
        [
            Cell::text(&t.event_name),
            Cell::text(&t.age_category),
            needed,
            status,
        ]
    });
    Rows::new(
        [
            column("event", "Event"),
            column("category", "Category"),
            column("needed_total", "Needed Total"),
            column("status", "Status"),
        ],
        rows.chain(no_event),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_comes_from_the_division_unless_overridden() {
        let division = Division::parse("Junior Men's 85kg");
        let target = target(&division, 84.0, None, None).unwrap();
        assert_eq!(target.gender, Gender::Men);
        assert_eq!(target.categories, ["Junior", "Senior"]);
        assert_eq!(target.class, up_to(85.0));
        assert_eq!(target.retired, None);
        let target = super::target(&division, 84.0, Some("Senior"), Some("+110kg")).unwrap();
        assert_eq!(target.categories, ["Senior"]);
        assert_eq!(target.class, over(110.0));
        assert!(super::target(&division, 84.0, None, Some("heavy")).is_err());
        let mixed = Division::parse("Men's/Women's Youth Under 12 40kg");
        assert!(super::target(&mixed, 40.0, None, None).is_err());
    }

    #[test]
    fn a_retired_class_is_checked_as_the_current_class_holding_the_bodyweight() {
        let division = Division::parse("Open Men's 79kg");
        let target = target(&division, 78.3, None, None).unwrap();
        assert_eq!(target.class, up_to(85.0));
        assert_eq!(target.retired, Some(up_to(79.0)));
        let heavy = target_for("Open Men's +110kg", 140.0);
        assert_eq!((heavy.class, heavy.retired), (over(110.0), None));
        let women = target_for("Junior Women's 63kg", 62.5);
        assert_eq!(women.class, up_to(69.0));
        let youth = target_for("Men's 16-17 Age Group 56kg", 55.5);
        assert_eq!(youth.class, up_to(60.0));
        let youth = target_for("Women's 16-17 Age Group 44kg", 43.0);
        assert_eq!(youth.class, up_to(45.0));
        let u13 = target_for("Men's 13 Under Age Group 44kg", 43.0);
        assert_eq!((u13.class, u13.retired), (up_to(44.0), None));
        for body_weight in [0.9, 12.0] {
            let error = target_for("Open Men's 79kg", body_weight);
            assert_eq!((error.class, error.retired), (up_to(79.0), None));
        }
    }

    #[test]
    fn a_fourteen_to_fifteen_lifter_is_checked_against_the_u15_classes() {
        let current = target_for("Men's 14-15 Age Group 50kg", 49.6);
        assert_eq!(current.categories, ["U15", "Senior"]);
        assert_eq!((current.class, current.retired), (up_to(50.0), None));
        let retired = target_for("Men's 14-15 Age Group 52kg", 49.6);
        assert_eq!(retired.class, up_to(50.0));
        assert_eq!(retired.retired, Some(up_to(52.0)));
        let retired = target_for("Men's 14-15 Age Group 48kg", 47.0);
        assert_eq!(retired.class, up_to(50.0));
        assert_eq!(retired.retired, Some(up_to(48.0)));
        let girls = target_for("Women's 14-15 Age Group 44kg", 43.0);
        assert_eq!(girls.class, up_to(45.0));
        assert_eq!(girls.retired, Some(up_to(44.0)));
        let youth = target_for("Men's 16-17 Age Group 56kg", 50.0);
        assert_eq!(youth.class, up_to(55.0));
        assert_eq!(youth.retired, Some(up_to(56.0)));
    }

    #[test]
    fn a_u15_fifty_kilo_lifter_counts_lifts_and_standards_at_fifty() {
        use crate::utils::stats::tests::row;
        let lift = |bw: f64, snatch: f64, cj: f64| {
            row(
                "Leo",
                "2026-09-01",
                "M",
                "Men's 14-15 Age Group 50kg",
                bw,
                [snatch, 0.0, 0.0],
                [cj, 0.0, 0.0],
            )
        };
        let target = target_for("Men's 14-15 Age Group 50kg", 49.6);
        let rows = vec![lift(49.6, 70.0, 90.0), lift(53.0, 80.0, 100.0)];
        assert_eq!(
            bests_within(&rows, "2025-10-12", target.class.limit()),
            (70.0, 90.0, 160.0)
        );
        let standard = |weight_class: &str, standard_a: f64| Standard {
            age_category: "U15".into(),
            gender: "Men".into(),
            weight_class: weight_class.into(),
            standard_a,
            standard_b: Some(standard_a - 10.0),
        };
        let standards = vec![standard("55kg", 200.0), standard("50kg", 170.0)];
        let json = Report::single("s", standards_table(&standards, &target, 160.0)).to_json();
        assert_eq!(json[0]["needed_total"], 170);
        assert_eq!(json[1]["status"], "Met");
        let totals = vec![QualifyingTotal {
            federation: None,
            event_name: "Youth Nationals".into(),
            gender: "Men".into(),
            age_category: "U15".into(),
            weight_class: "55kg".into(),
            qualifying_total: 150.0,
            invitation_total: None,
        }];
        let json = Report::single("t", totals_table(&totals, &target, 160.0)).to_json();
        assert_eq!(
            json[0]["status"],
            "No event lists a 50kg total for this category"
        );
    }

    fn target_for(division: &str, body_weight: f64) -> Target {
        target(&Division::parse(division), body_weight, None, None).unwrap()
    }

    #[test]
    fn a_result_with_an_unresolved_identity_does_not_count() {
        let mut row = crate::utils::stats::tests::raw_row([105.0, 111.0, 0.0], [130.0, 140.0, 0.0]);
        assert_eq!(
            bests_within(std::slice::from_ref(&row), "2000-01-01", f64::INFINITY).2,
            251.0
        );
        row.identity_conflict = true;
        assert_eq!(bests_within(&[row], "2000-01-01", f64::INFINITY).2, 0.0);
    }

    #[test]
    fn totals_made_in_a_heavier_class_do_not_count() {
        use crate::utils::stats::tests::row;
        let lift = |date: &str, bw: f64, snatch: f64, cj: f64| {
            row(
                "Roy",
                date,
                "M",
                "Junior Men's 79kg",
                bw,
                [snatch, 0.0, 0.0],
                [cj, 0.0, 0.0],
            )
        };
        let rows = vec![
            lift("2026-03-01", 78.3, 127.0, 163.0),
            lift("2026-06-01", 80.75, 130.0, 160.0),
            lift("2026-09-13", 74.9, -120.0, 150.0),
            lift("2025-01-01", 74.0, 140.0, 170.0),
        ];
        assert_eq!(bests_within(&rows, "2025-10-12", 75.0), (0.0, 150.0, 0.0));
        assert_eq!(
            bests_within(&rows, "2025-10-12", f64::INFINITY),
            (130.0, 163.0, 290.0)
        );
        assert_eq!(
            bests_within(&rows, "2025-10-12", 85.0),
            (130.0, 163.0, 290.0)
        );
    }

    #[test]
    fn the_latest_division_comes_from_usa_results_and_none_are_left_of_a_canadian_lifter() {
        use crate::utils::stats::tests::row;
        let result = |date: &str, age: &str, federation: &str| {
            let mut lift = row(
                "Ada",
                date,
                "M",
                age,
                80.0,
                [100.0, 0.0, 0.0],
                [120.0, 0.0, 0.0],
            );
            lift.federation = federation.into();
            lift
        };
        let mixed = usa_results(vec![
            result("2026-01-10", "Junior Men's 81kg", "USAW"),
            result("2026-06-01", "Senior Men's 89kg", "WCH"),
            result("2026-07-01", "Senior Men's 96kg", "BWL"),
        ]);
        assert_eq!(
            chronological(&mixed).last().map(|row| row.age.as_str()),
            Some("Junior Men's 81kg")
        );
        assert!(usa_results(vec![result("2026-06-01", "Senior Men's 89kg", "WCH")]).is_empty());
    }

    #[test]
    fn hidden_federations_and_impossible_bodyweights_do_not_count() {
        use crate::utils::stats::tests::row;
        let lift = |bw: f64, snatch: f64, cj: f64| {
            row(
                "Ada",
                "2026-03-01",
                "M",
                "Open Men's 79kg",
                bw,
                [snatch, 0.0, 0.0],
                [cj, 0.0, 0.0],
            )
        };
        let mut british = lift(74.0, 110.0, 130.0);
        british.federation = "BWL".into();
        let mut canadian = lift(74.0, 112.0, 132.0);
        canadian.federation = "WCH".into();
        let rows = vec![
            british,
            canadian,
            lift(0.9, 105.0, 125.0),
            lift(0.0, 104.0, 124.0),
            lift(74.5, 90.0, 110.0),
        ];
        assert_eq!(
            bests_within(&rows, "2025-10-12", 75.0),
            (90.0, 110.0, 200.0)
        );
        assert_eq!(
            bests_within(&rows, "2025-10-12", f64::INFINITY),
            (105.0, 125.0, 230.0)
        );
    }

    #[test]
    fn tables_show_what_is_met_and_what_is_left() {
        let standards = vec![Standard {
            age_category: "Youth".into(),
            gender: "Men".into(),
            weight_class: "+94kg".into(),
            standard_a: 260.0,
            standard_b: Some(240.0),
        }];
        let target = Target {
            gender: Gender::Men,
            categories: vec!["U17".into()],
            class: over(94.0),
            retired: None,
        };
        let json = Report::single("s", standards_table(&standards, &target, 250.0)).to_json();
        assert_eq!(json[0]["status"], "10 to go");
        assert_eq!(json[1]["status"], "Met");

        let totals = vec![QualifyingTotal {
            federation: None,
            event_name: "Nationals".into(),
            gender: "Men".into(),
            age_category: "U17".into(),
            weight_class: "94+kg".into(),
            qualifying_total: 0.0,
            invitation_total: None,
        }];
        let json = Report::single("t", totals_table(&totals, &target, 250.0)).to_json();
        assert_eq!(json[0]["status"], "No standard");
    }
}
