use unicode_normalization::UnicodeNormalization;

use crate::types::lifting_results::{LiftingResults, PrMarks};

pub(crate) const SINCLAIR_MEN: (f64, f64) = (0.722_762_521, 193.609);
pub(crate) const SINCLAIR_WOMEN: (f64, f64) = (0.787_004_341, 153.757);
macro_rules! sinclair_coefficient_years {
    () => {
        "2021-24"
    };
}
pub(crate) const SINCLAIR_LABEL: &str = concat!("Sinclair (", sinclair_coefficient_years!(), ")");
pub(crate) const SINCLAIR_WITH_COEFFICIENTS: &str = concat!(
    "Sinclair (",
    sinclair_coefficient_years!(),
    " coefficients)"
);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Gender {
    Men,
    Women,
}

impl Gender {
    pub fn label(self) -> &'static str {
        match self {
            Gender::Men => "Men",
            Gender::Women => "Women",
        }
    }

    pub fn parse(value: &str) -> Option<Gender> {
        match value.trim().to_ascii_lowercase().as_str() {
            "men" | "man" | "m" | "male" | "males" => Some(Gender::Men),
            "women" | "woman" | "w" | "f" | "female" | "females" => Some(Gender::Women),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Division {
    pub gender: Option<Gender>,
    pub category: Option<String>,
    pub(crate) weight_class: Option<String>,
}

impl Division {
    pub fn parse(division: &str) -> Division {
        let lower = division.to_ascii_lowercase();
        Division {
            gender: gender(&lower),
            category: category(&lower),
            weight_class: division.split_whitespace().last().and_then(weight_class),
        }
    }
}

fn gender(lower: &str) -> Option<Gender> {
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|word| !word.is_empty())
        .collect();
    let names = |markers: &[&str]| words.iter().any(|word| markers.contains(word));
    let women = names(&[
        "women", "woman", "womens", "female", "females", "girl", "girls",
    ]);
    let men = names(&["men", "man", "mens", "male", "males", "boy", "boys"]);
    match (men, women) {
        (true, false) => Some(Gender::Men),
        (false, true) => Some(Gender::Women),
        _ => None,
    }
}

fn category(lower: &str) -> Option<String> {
    if let Some(rest) = lower.split("masters (").nth(1) {
        let start: String = rest.chars().take_while(char::is_ascii_digit).collect();
        return (!start.is_empty()).then(|| format!("Masters {start}"));
    }
    if lower.starts_with("open") || lower.contains(" open ") || lower.contains("senior") {
        return Some("Senior".into());
    }
    if lower.contains("junior") {
        return Some("Junior".into());
    }
    if lower.contains("under 23") {
        return Some("U23".into());
    }
    for (marker, label) in [
        ("under 17", "U17"),
        ("under 16", "U17"),
        ("under 15", "U15"),
        ("under 14", "U15"),
        ("under 13", "U13"),
        ("under 12", "U13"),
        ("under 11", "U11"),
        ("under 10", "U11"),
        ("16-17", "U17"),
        ("14-15", "U15"),
        ("13 under", "U13"),
        ("11 under", "U11"),
        ("youth", "U17"),
    ] {
        if lower.contains(marker) {
            return Some(label.into());
        }
    }
    None
}

pub(crate) fn weight_class(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let number = ["kg", "KG", "Kg"]
        .into_iter()
        .find_map(|unit| trimmed.strip_suffix(unit))
        .unwrap_or(trimmed)
        .trim();
    let (open, digits) = match (number.strip_prefix('+'), number.strip_suffix('+')) {
        (Some(rest), _) | (None, Some(rest)) => (true, rest),
        (None, None) => (false, number),
    };
    let is_class = digits.starts_with(|character: char| character.is_ascii_digit())
        && digits
            .chars()
            .all(|character| character.is_ascii_digit() || character == '.');
    match (is_class, open) {
        (true, true) => Some(format!("{digits}+")),
        (true, false) => Some(digits.to_string()),
        (false, _) => None,
    }
}

pub(crate) const PLAUSIBLE_BODY_WEIGHT: std::ops::RangeInclusive<f64> = 15.0..=250.0;

pub(crate) fn sinclair(total: f64, body_weight: f64, gender: Gender) -> Option<f64> {
    if total <= 0.0 || !total.is_finite() || !PLAUSIBLE_BODY_WEIGHT.contains(&body_weight) {
        return None;
    }
    let (a, b) = match gender {
        Gender::Men => SINCLAIR_MEN,
        Gender::Women => SINCLAIR_WOMEN,
    };
    let coefficient = if body_weight >= b {
        1.0
    } else {
        10f64.powf(a * (body_weight / b).log10().powi(2))
    };
    Some(total * coefficient)
}

pub(crate) const QPOINTS_MEN: (f64, f64, f64, f64) = (463.26, 416.7, -47.87, 18.93);
pub(crate) const QPOINTS_WOMEN: (f64, f64, f64, f64) = (306.54, 266.5, -19.44, 18.61);
pub(crate) const QPOINTS_MIN_BODY_WEIGHT_MEN: f64 = 50.0;
pub(crate) const QPOINTS_MIN_BODY_WEIGHT_WOMEN: f64 = 41.0;
pub(crate) const QPOINTS_LABEL: &str = "Q-points";

pub(crate) fn qpoints(total: f64, body_weight: f64, gender: Gender) -> Option<f64> {
    if total <= 0.0 || !total.is_finite() || !PLAUSIBLE_BODY_WEIGHT.contains(&body_weight) {
        return None;
    }
    let ((t_max, b0, b1, b2), floor) = match gender {
        Gender::Men => (QPOINTS_MEN, QPOINTS_MIN_BODY_WEIGHT_MEN),
        Gender::Women => (QPOINTS_WOMEN, QPOINTS_MIN_BODY_WEIGHT_WOMEN),
    };
    let scaled = body_weight.max(floor) / 100.0;
    Some(total * t_max / (b0 + b1 * scaled.powi(-2) + b2 * scaled.powi(2)))
}

pub(crate) fn qpoints_apply(division: &Division) -> bool {
    !matches!(
        division.category.as_deref(),
        Some("U17" | "U15" | "U13" | "U11")
    )
}

pub fn row_qpoints(row: &LiftingResults) -> Option<f64> {
    let division = Division::parse(&row.age);
    if !plausible(row) || !qpoints_apply(&division) {
        return None;
    }
    qpoints(row.total, row.body_weight, division.gender?)
}

pub fn row_sinclair(row: &LiftingResults) -> Option<f64> {
    if !plausible(row) {
        return None;
    }
    sinclair(
        row.total,
        row.body_weight,
        Division::parse(&row.age).gender?,
    )
}

pub(crate) fn consistent_total(row: &LiftingResults) -> bool {
    row.total <= 0.0 || (row.total - (row.snatch_best + row.cj_best)).abs() <= 0.5
}

pub(crate) const MAX_SNATCH: f64 = 230.0;
pub(crate) const MAX_CJ: f64 = 275.0;
pub(crate) const MAX_TOTAL: f64 = 500.0;
pub(crate) const MAX_ATTEMPT_JUMP: f64 = 1.5;

pub fn plausible(row: &LiftingResults) -> bool {
    consistent_total(row)
        && row.total <= MAX_TOTAL
        && plausible_lift(row, Lift::Snatch)
        && plausible_lift(row, Lift::CleanAndJerk)
}

fn plausible_lift(row: &LiftingResults, lift: Lift) -> bool {
    let ceiling = match lift {
        Lift::Snatch => MAX_SNATCH,
        Lift::CleanAndJerk => MAX_CJ,
    };
    if lift.best(row) > ceiling {
        return false;
    }
    let weights = lift.attempts(row).map(f64::abs);
    lift.attempts(row)
        .iter()
        .enumerate()
        .all(|(index, attempt)| {
            let heaviest_other = weights
                .iter()
                .enumerate()
                .filter(|(other, weight)| *other != index && **weight > 0.0)
                .map(|(_, weight)| *weight)
                .fold(0.0, f64::max);
            *attempt <= 0.0
                || heaviest_other == 0.0
                || *attempt <= heaviest_other * MAX_ATTEMPT_JUMP
        })
}

pub(crate) fn valid_total(row: &LiftingResults) -> Option<f64> {
    (row.total > 0.0 && plausible(row)).then_some(row.total)
}

pub(crate) fn valid_lift(row: &LiftingResults, lift: Lift) -> Option<f64> {
    let best = lift.best(row);
    (best > 0.0 && plausible(row)).then_some(best)
}

pub(crate) fn points(value: Option<f64>) -> String {
    value.map(|value| format!("{value:.2}")).unwrap_or_default()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Lift {
    Snatch,
    CleanAndJerk,
}

impl Lift {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Lift::Snatch => "Snatch",
            Lift::CleanAndJerk => "C&J",
        }
    }

    pub(crate) fn attempts(self, row: &LiftingResults) -> [f64; 3] {
        match self {
            Lift::Snatch => [row.snatch1, row.snatch2, row.snatch3],
            Lift::CleanAndJerk => [row.cj1, row.cj2, row.cj3],
        }
    }

    pub(crate) fn best(self, row: &LiftingResults) -> f64 {
        match self {
            Lift::Snatch => row.snatch_best,
            Lift::CleanAndJerk => row.cj_best,
        }
    }
}

pub(crate) fn bombed_out(row: &LiftingResults) -> bool {
    row.snatch_best <= 0.0 || row.cj_best <= 0.0 || row.total <= 0.0
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct AttemptHabits {
    pub(crate) taken: [usize; 3],
    pub(crate) made: [usize; 3],
    pub(crate) jump_1_2: Option<f64>,
    pub(crate) jump_2_3: Option<f64>,
    pub(crate) opener_share: Option<f64>,
}

impl AttemptHabits {
    pub(crate) fn make_rate(&self, attempt: usize) -> Option<f64> {
        let taken = *self.taken.get(attempt)?;
        let made = *self.made.get(attempt)?;
        (taken > 0).then(|| made as f64 * 100.0 / taken as f64)
    }
}

pub(crate) fn attempt_habits(rows: &[&LiftingResults], lift: Lift) -> AttemptHabits {
    let mut habits = AttemptHabits::default();
    let (mut jumps_1_2, mut jumps_2_3, mut shares) = (Vec::new(), Vec::new(), Vec::new());
    for row in rows {
        let attempts = lift.attempts(row);
        for ((attempt, taken), made) in attempts
            .iter()
            .zip(habits.taken.iter_mut())
            .zip(habits.made.iter_mut())
        {
            if *attempt != 0.0 && attempt.is_finite() {
                *taken += 1;
                if *attempt > 0.0 {
                    *made += 1;
                }
            }
        }
        let weights = attempts.map(f64::abs);
        if weights[0] > 0.0 && weights[1] > 0.0 {
            jumps_1_2.push(weights[1] - weights[0]);
        }
        if weights[1] > 0.0 && weights[2] > 0.0 {
            jumps_2_3.push(weights[2] - weights[1]);
        }
        let best = lift.best(row);
        if best > 0.0 && weights[0] > 0.0 {
            shares.push(weights[0] * 100.0 / best);
        }
    }
    habits.jump_1_2 = average(&jumps_1_2);
    habits.jump_2_3 = average(&jumps_2_3);
    habits.opener_share = average(&shares);
    habits
}

pub(crate) fn average(values: &[f64]) -> Option<f64> {
    (!values.is_empty()).then(|| values.iter().sum::<f64>() / values.len() as f64)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct PrFlags {
    pub(crate) snatch: bool,
    pub(crate) cj: bool,
    pub(crate) total: bool,
}

impl PrFlags {
    pub(crate) fn marks(self) -> String {
        [(self.snatch, "S"), (self.cj, "CJ"), (self.total, "T")]
            .into_iter()
            .filter_map(|(pr, mark)| pr.then_some(mark))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

pub(crate) fn pr_flags(rows: &[&LiftingResults]) -> Vec<PrFlags> {
    let mut best = (0.0f64, 0.0f64, 0.0f64);
    let mut seen = false;
    rows.iter()
        .map(|row| {
            if !plausible(row) {
                return PrFlags::default();
            }
            let flags = PrFlags {
                snatch: seen && row.snatch_best > best.0,
                cj: seen && row.cj_best > best.1,
                total: seen && row.total > best.2,
            };
            best = (
                best.0.max(row.snatch_best),
                best.1.max(row.cj_best),
                best.2.max(row.total),
            );
            seen = true;
            flags
        })
        .collect()
}

fn oldest_first(a: &LiftingResults, b: &LiftingResults) -> std::cmp::Ordering {
    a.date.cmp(&b.date).then_with(|| a.meet.cmp(&b.meet))
}

pub(crate) fn chronological(rows: &[LiftingResults]) -> Vec<&LiftingResults> {
    let mut sorted: Vec<&LiftingResults> = rows.iter().collect();
    sorted.sort_by(|a, b| oldest_first(a, b));
    sorted
}

pub(crate) fn chronological_indexes(rows: &[LiftingResults]) -> Vec<(usize, &LiftingResults)> {
    let mut indexed: Vec<(usize, &LiftingResults)> = rows.iter().enumerate().collect();
    indexed.sort_by(|(a, row_a), (b, row_b)| oldest_first(row_a, row_b).then_with(|| b.cmp(a)));
    indexed
}

pub(crate) fn pr_flags_at(prs: &PrMarks, index: usize) -> PrFlags {
    PrFlags {
        snatch: prs.set.snatch.contains(&index),
        cj: prs.set.cj.contains(&index),
        total: prs.set.total.contains(&index),
    }
}

pub(crate) fn fold(value: &str) -> String {
    if value.is_ascii() {
        let mut folded = String::with_capacity(value.len());
        for word in value.split_whitespace() {
            if !folded.is_empty() {
                folded.push(' ');
            }
            folded.extend(word.chars().map(|character| character.to_ascii_lowercase()));
        }
        return folded;
    }
    value
        .nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(crate) fn folded_words(value: &str) -> String {
    fold(value)
        .chars()
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn number(value: f64) -> String {
    if value == 0.0 {
        return "0".to_string();
    }
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        format!("{value:.2}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

pub(crate) fn percentage(part: usize, whole: usize) -> f64 {
    if whole == 0 {
        0.0
    } else {
        part as f64 / whole as f64 * 100.0
    }
}

pub(crate) fn percent(value: Option<f64>) -> String {
    value
        .map(|value| format!("{value:.1}%"))
        .unwrap_or_else(|| "N/A".into())
}

pub(crate) fn signed_kg(value: Option<f64>) -> String {
    value
        .map(|value| {
            let rounded = (value * 100.0).round() / 100.0;
            let sign = if rounded > 0.0 { "+" } else { "" };
            format!("{sign}{}kg", number(rounded))
        })
        .unwrap_or_else(|| "N/A".into())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn row(
        name: &str,
        date: &str,
        meet: &str,
        age: &str,
        bw: f64,
        snatch: [f64; 3],
        cj: [f64; 3],
    ) -> LiftingResults {
        let best = |lifts: [f64; 3]| lifts.iter().copied().fold(0.0, f64::max);
        let (sb, cb) = (best(snatch), best(cj));
        LiftingResults {
            federation: "USAW".into(),
            meet: meet.into(),
            date: date.into(),
            name: name.into(),
            age: age.into(),
            body_weight: bw,
            snatch1: snatch[0],
            snatch2: snatch[1],
            snatch3: snatch[2],
            snatch_best: sb,
            cj1: cj[0],
            cj2: cj[1],
            cj3: cj[2],
            cj_best: cb,
            total: if sb > 0.0 && cb > 0.0 { sb + cb } else { 0.0 },
            adaptive: false,
            lifter_id: None,
            sole_lifter_id: None,
        }
    }

    #[test]
    fn parses_divisions() {
        let open = Division::parse("Open Men's 89kg");
        assert_eq!(open.gender, Some(Gender::Men));
        assert_eq!(open.category.as_deref(), Some("Senior"));
        assert_eq!(open.weight_class.as_deref(), Some("89"));
        let masters = Division::parse("Women's Masters (40-44) +87kg");
        assert_eq!(masters.gender, Some(Gender::Women));
        assert_eq!(masters.category.as_deref(), Some("Masters 40"));
        assert_eq!(masters.weight_class.as_deref(), Some("87+"));
        assert_eq!(
            Division::parse("Men's 16-17 Age Group 81kg")
                .category
                .as_deref(),
            Some("U17")
        );
        assert_eq!(
            Division::parse("Women's 13 Under Age Group 40kg")
                .category
                .as_deref(),
            Some("U13")
        );
        assert_eq!(
            Division::parse("Women's Youth Under 15 45Kg")
                .category
                .as_deref(),
            Some("U15")
        );
        assert_eq!(
            Division::parse("Junior Women's 64kg").category.as_deref(),
            Some("Junior")
        );
        assert_eq!(weight_class("110+kg").as_deref(), Some("110+"));
        assert_eq!(weight_class("+110kg").as_deref(), Some("110+"));
        assert_eq!(weight_class("Open"), None);
    }

    #[test]
    fn weight_classes_parse_as_the_website_reads_them() {
        for (raw, class) in [
            ("69", Some("69")),
            ("86+", Some("86+")),
            ("+86", Some("86+")),
            ("110+", Some("110+")),
            ("+110", Some("110+")),
            ("71kg", Some("71")),
            ("+86kg", Some("86+")),
            ("86+kg", Some("86+")),
            ("+110KG", Some("110+")),
            ("45Kg", Some("45")),
            (" 63 ", Some("63")),
            ("+110+", None),
            (".5", None),
            ("69kgkg", None),
            ("", None),
            ("Open", None),
        ] {
            assert_eq!(weight_class(raw).as_deref(), class, "{raw:?}");
        }
    }

    #[test]
    fn parses_british_youth_divisions() {
        let girls = Division::parse("Girl's Development Under 10 / Under 12");
        assert_eq!(girls.gender, Some(Gender::Women));
        let mixed = Division::parse("Men's/Women's Youth Under 12");
        assert_eq!(mixed.gender, None);
        assert_eq!(mixed.category.as_deref(), Some("U13"));
        let boys = Division::parse("Boy's Development Under 12");
        assert_eq!(boys.gender, Some(Gender::Men));
        assert_eq!(boys.category.as_deref(), Some("U13"));
        assert_eq!(
            Division::parse("Men's/Women's Under 23")
                .category
                .as_deref(),
            Some("U23")
        );
        assert_eq!(
            Division::parse("Women's Youth 49kg").category.as_deref(),
            Some("U17")
        );
        assert_eq!(
            Division::parse("Men's 13 Under Age Group 44kg").gender,
            Some(Gender::Men)
        );
        let mut row = tests::row(
            "A",
            "2025-06-01",
            "M",
            "Men's/Women's Youth Under 12",
            40.0,
            [30.0, 0.0, 0.0],
            [40.0, 0.0, 0.0],
        );
        assert_eq!(row_sinclair(&row), None);
        row.age = "Girl's Development Under 12".into();
        assert!(row_sinclair(&row).is_some());
    }

    #[test]
    fn sinclair_matches_the_formula() {
        let score = sinclair(300.0, 89.0, Gender::Men).unwrap();
        assert!((score - 362.63).abs() < 0.01, "{score}");
        let score = sinclair(200.0, 64.0, Gender::Women).unwrap();
        assert!((score - 260.06).abs() < 0.01, "{score}");
        assert_eq!(sinclair(300.0, 200.0, Gender::Men), Some(300.0));
        assert_eq!(sinclair(0.0, 89.0, Gender::Men), None);
        assert_eq!(sinclair(200.0, 0.0, Gender::Women), None);
        assert_eq!(sinclair(34.0, 0.9, Gender::Women), None);
        assert_eq!(sinclair(148.0, 12.0, Gender::Men), None);
        let mut shifted = tests::row(
            "A",
            "2025-12-11",
            "M",
            "Open Men's 110kg",
            105.0,
            [127.0, 0.0, 0.0],
            [135.0, 0.0, 0.0],
        );
        shifted.total = 148.0;
        assert!(!consistent_total(&shifted));
        assert_eq!(row_sinclair(&shifted), None);
    }

    #[test]
    fn qpoints_match_the_published_formula() {
        let score = qpoints(300.0, 89.0, Gender::Men).unwrap();
        assert!((score - 374.34).abs() < 0.01, "{score}");
        let score = qpoints(200.0, 64.0, Gender::Women).unwrap();
        assert!((score - 270.48).abs() < 0.01, "{score}");
        assert_eq!(
            qpoints(100.0, 45.0, Gender::Men),
            qpoints(100.0, 50.0, Gender::Men)
        );
        assert_eq!(
            qpoints(100.0, 38.0, Gender::Women),
            qpoints(100.0, 41.0, Gender::Women)
        );
        assert_eq!(qpoints(0.0, 89.0, Gender::Men), None);
        assert_eq!(qpoints(148.0, 12.0, Gender::Men), None);
    }

    #[test]
    fn qpoints_skip_youth_divisions() {
        let senior = tests::row(
            "A",
            "2026-01-01",
            "M",
            "Open Men's 89kg",
            88.0,
            [140.0, 0.0, 0.0],
            [170.0, 0.0, 0.0],
        );
        let masters = tests::row(
            "B",
            "2026-01-01",
            "M",
            "Women's Masters (40-44) 69kg",
            68.0,
            [70.0, 0.0, 0.0],
            [90.0, 0.0, 0.0],
        );
        let youth = tests::row(
            "C",
            "2026-01-01",
            "M",
            "Men's 16-17 Age Group 81kg",
            80.0,
            [110.0, 0.0, 0.0],
            [140.0, 0.0, 0.0],
        );
        assert!(row_qpoints(&senior).is_some());
        assert!(row_qpoints(&masters).is_some());
        assert_eq!(row_qpoints(&youth), None);
        assert!(row_sinclair(&youth).is_some());
    }

    #[test]
    fn attempt_habits_count_makes_jumps_and_openers() {
        let a = row(
            "A",
            "2026-01-01",
            "M1",
            "Open Men's 89kg",
            88.0,
            [100.0, -105.0, 105.0],
            [130.0, 135.0, -140.0],
        );
        let b = row(
            "A",
            "2026-02-01",
            "M2",
            "Open Men's 89kg",
            88.0,
            [102.0, 106.0, 0.0],
            [-132.0, -132.0, -132.0],
        );
        let rows = vec![&a, &b];
        let snatch = attempt_habits(&rows, Lift::Snatch);
        assert_eq!(snatch.taken, [2, 2, 1]);
        assert_eq!(snatch.made, [2, 1, 1]);
        assert_eq!(snatch.jump_1_2, Some(4.5));
        assert_eq!(snatch.jump_2_3, Some(0.0));
        assert_eq!(snatch.make_rate(1), Some(50.0));
        let cj = attempt_habits(&rows, Lift::CleanAndJerk);
        assert_eq!(cj.made, [1, 1, 0]);
        assert!(bombed_out(&b));
        assert!(!bombed_out(&a));
    }

    #[test]
    fn prs_are_lifts_beating_everything_before() {
        let first = row(
            "A",
            "2026-01-01",
            "M1",
            "Open Men's 89kg",
            88.0,
            [100.0, 0.0, 0.0],
            [130.0, 0.0, 0.0],
        );
        let second = row(
            "A",
            "2026-02-01",
            "M2",
            "Open Men's 89kg",
            88.0,
            [105.0, 0.0, 0.0],
            [125.0, 0.0, 0.0],
        );
        let third = row(
            "A",
            "2026-03-01",
            "M3",
            "Open Men's 89kg",
            88.0,
            [101.0, 0.0, 0.0],
            [131.0, 0.0, 0.0],
        );
        let flags = pr_flags(&[&first, &second, &third]);
        assert_eq!(flags[0], PrFlags::default());
        assert_eq!(
            flags[1],
            PrFlags {
                snatch: true,
                cj: false,
                total: false
            }
        );
        assert_eq!(
            flags[2],
            PrFlags {
                snatch: false,
                cj: true,
                total: true
            }
        );
        assert_eq!(flags[2].marks(), "CJ T");
    }

    pub(crate) fn raw_row(snatch: [f64; 3], cj: [f64; 3]) -> LiftingResults {
        row(
            "A",
            "2026-04-04",
            "M",
            "Men's 14-15 Age Group 79+kg",
            90.8,
            snatch,
            cj,
        )
    }

    #[test]
    fn typo_attempts_and_lifts_over_the_world_records_are_source_errors() {
        let typo = raw_row([-63.0, 633.0, 65.0], [85.0, 90.0, -95.0]);
        assert!(consistent_total(&typo));
        assert!(!plausible(&typo));
        assert_eq!(valid_total(&typo), None);
        assert_eq!(row_sinclair(&typo), None);
        assert!(!plausible(&raw_row(
            [8686.0, 90.0, -93.0],
            [110.0, 0.0, 0.0]
        )));
        assert!(!plausible(&raw_row(
            [136.0, 0.0, 0.0],
            [136.0, 1411.0, 145.0]
        )));
        assert!(!plausible(&raw_row(
            [100.0, 200.0, 300.0],
            [100.0, 0.0, 0.0]
        )));
        assert!(!plausible(&raw_row([200.0, 0.0, 0.0], [300.0, 0.0, 0.0])));
        assert!(plausible(&raw_row(
            [-60.0, 60.0, 66.0],
            [80.0, 85.0, -90.0]
        )));
        assert!(plausible(&raw_row([20.0, 25.0, 30.0], [25.0, 30.0, 0.0])));
        assert!(plausible(&raw_row([225.0, 0.0, 0.0], [267.0, 0.0, 0.0])));
        assert_eq!(
            valid_lift(
                &raw_row([100.0, 0.0, 0.0], [-120.0, -120.0, -120.0]),
                Lift::Snatch
            ),
            Some(100.0)
        );
    }

    #[test]
    fn a_typo_is_no_pr_and_does_not_block_later_prs() {
        let first = raw_row([60.0, 63.0, 65.0], [85.0, 90.0, 95.0]);
        let typo = raw_row([-63.0, 633.0, 65.0], [85.0, 90.0, -95.0]);
        let real = raw_row([66.0, 68.0, 70.0], [90.0, 95.0, 98.0]);
        let flags = pr_flags(&[&first, &typo, &real]);
        assert_eq!(flags[1], PrFlags::default());
        assert!(flags[2].snatch && flags[2].cj && flags[2].total);
    }

    #[test]
    fn fold_composes_accents_like_the_server() {
        assert_eq!(fold("Jose\u{301}  Garci\u{301}a"), fold("JOSÉ García"));
        assert_eq!(fold(" Jane   Doe "), "jane doe");
        assert_eq!(fold("\tJANE\x0bDoe\r\n"), "jane doe");
        assert_eq!(fold(""), "");
        assert_eq!(fold("ΣΟΦΙΑ  Παπαδοπουλος"), "σοφια παπαδοπουλος");
    }

    #[test]
    fn numbers_format_compactly() {
        assert_eq!(number(215.0), "215");
        assert_eq!(number(88.35), "88.35");
        assert_eq!(signed_kg(Some(4.5)), "+4.5kg");
        assert_eq!(percent(None), "N/A");
        assert_eq!(Gender::parse("F"), Some(Gender::Women));
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    fn gender() -> impl Strategy<Value = Gender> {
        prop::sample::select(vec![Gender::Men, Gender::Women])
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_folded_name_folds_to_itself_with_single_spaces(name in ".{0,24}") {
            let folded = fold(&name);
            prop_assert_eq!(fold(&folded), folded.clone());
            prop_assert_eq!(folded.trim(), folded.as_str());
            prop_assert!(!folded.contains("  "));
            let words = folded_words(&name);
            prop_assert_eq!(folded_words(&words), words);
        }

        #[test]
        fn names_differing_only_in_case_and_spacing_fold_alike(
            words in prop::collection::vec("[A-Za-zÀ-ÖØ-Þà-öø-þ'-]{1,8}", 1..4),
            spaces in prop::collection::vec("[ \t\n]{1,3}", 0..5),
        ) {
            let plain = words.join(" ");
            let mut spaced = spaces.first().cloned().unwrap_or_default();
            for (index, word) in words.iter().enumerate() {
                spaced.push_str(&word.to_uppercase());
                spaced.push_str(spaces.get(index + 1).map_or(" ", String::as_str));
            }
            prop_assert_eq!(fold(&spaced), fold(&plain));
        }

        #[test]
        fn a_gender_reads_back_from_its_label(gender in gender()) {
            prop_assert_eq!(Gender::parse(gender.label()), Some(gender));
            prop_assert_eq!(Gender::parse(&format!("  {}  ", gender.label().to_uppercase())), Some(gender));
        }

        #[test]
        fn any_division_parses_without_failing(division in ".{0,40}") {
            let parsed = Division::parse(&division);
            if let Some(class) = parsed.weight_class {
                prop_assert_eq!(weight_class(&class), Some(class));
            }
        }

        #[test]
        fn a_division_reads_its_gender_category_and_class(
            gender in gender(),
            age in prop::sample::select(vec![
                ("Open", "Senior"), ("Junior", "Junior"), ("16-17 Age Group", "U17"),
                ("Youth", "U17"), ("14-15 Age Group", "U15"), ("Masters (40-44)", "Masters 40"),
            ]),
            class in 30_u32..200,
            plus in any::<bool>(),
        ) {
            let plus = if plus { "+" } else { "" };
            let label = match gender {
                Gender::Men => "Men's",
                Gender::Women => "Women's",
            };
            let parsed = Division::parse(&format!("{} {label} {class}{plus}kg", age.0));
            prop_assert_eq!(parsed.gender, Some(gender));
            prop_assert_eq!(parsed.category.as_deref(), Some(age.1));
            prop_assert_eq!(parsed.weight_class, Some(format!("{class}{plus}")));
        }

        #[test]
        fn a_number_shows_its_value_to_two_places_without_trailing_zeros(value in -1e6_f64..1e6) {
            let shown = number(value);
            prop_assert_ne!(shown.as_str(), "-0");
            prop_assert!(!shown.ends_with('.'));
            if shown.contains('.') {
                prop_assert!(!shown.ends_with('0'), "{}", shown);
            }
            let read: f64 = shown.parse().unwrap();
            prop_assert!((read - value).abs() <= 0.005 + 1e-9, "{value} shown as {shown}");
            prop_assert_eq!(crate::utils::output::value(&shown).as_f64(), Some(read));
        }

        #[test]
        fn signed_kilograms_carry_a_plus_only_above_zero(value in -1e4_f64..1e4) {
            let shown = signed_kg(Some(value));
            let rounded = (value * 100.0).round() / 100.0;
            prop_assert_eq!(shown.starts_with('+'), rounded > 0.0, "{}", shown);
            prop_assert!(shown.ends_with("kg"));
            prop_assert!(!shown.starts_with("-0kg"));
        }

        #[test]
        fn scores_grow_with_the_total_and_need_a_plausible_bodyweight(
            gender in gender(),
            total in 1.0_f64..500.0,
            more in 0.0_f64..100.0,
            body_weight in 0.0_f64..400.0,
        ) {
            let plausible = PLAUSIBLE_BODY_WEIGHT.contains(&body_weight);
            for score in [sinclair, qpoints] {
                let lower = score(total, body_weight, gender);
                prop_assert_eq!(lower.is_some(), plausible);
                if let (Some(lower), Some(higher)) = (lower, score(total + more, body_weight, gender)) {
                    prop_assert!(lower.is_finite() && lower > 0.0);
                    prop_assert!(higher >= lower);
                }
            }
            if let Some(sinclair) = sinclair(total, body_weight, gender) {
                prop_assert!(sinclair >= total);
            }
        }
    }
}
