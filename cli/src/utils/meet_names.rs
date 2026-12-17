use std::collections::BTreeMap;

use crate::types::lifting_results::LiftingResults;
use crate::utils::stats::folded_words;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum NationalEvent {
    NationalChampionships,
    MastersAndUniversity,
}

pub(crate) struct FoldedMeet {
    words: String,
    year: Option<String>,
    registered_event: Option<NationalEvent>,
    national_championships_result: bool,
    masters_or_university_result: bool,
}

impl FoldedMeet {
    pub(crate) fn new(meet: &str) -> Self {
        let words = folded_words(meet);
        Self {
            year: meet_year(&words).map(str::to_owned),
            registered_event: national_event(&words),
            national_championships_result: is_national_championships_result(&words),
            masters_or_university_result: is_masters_or_university_result(&words),
            words,
        }
    }

    pub(crate) fn registration_covers(&self, result: &FoldedMeet) -> bool {
        if self.words == result.words {
            return true;
        }
        if self.year.is_none() || self.year != result.year {
            return false;
        }
        match self.registered_event {
            Some(NationalEvent::NationalChampionships) => result.national_championships_result,
            Some(NationalEvent::MastersAndUniversity) => result.masters_or_university_result,
            None => false,
        }
    }
}

pub(crate) fn equivalent_meets(registration_meet: &str, result_meet: &str) -> bool {
    FoldedMeet::new(registration_meet).registration_covers(&FoldedMeet::new(result_meet))
}

pub(crate) fn result_meet_aliases(meet: &str) -> Vec<String> {
    let mut aliases = vec![meet.to_string()];
    let normalized = folded_words(meet);
    let Some(year) = meet_year(&normalized) else {
        return aliases;
    };

    match national_event(&normalized) {
        Some(NationalEvent::NationalChampionships) => {
            aliases.push(format!(
                "The {year} National Junior Championships, Powered by Rogue Fitness"
            ));
            aliases.push(format!(
                "The {year} National Youth Championships, Powered by Rogue Fitness"
            ));
        }
        Some(NationalEvent::MastersAndUniversity) => {
            aliases.push(format!(
                "The {year} USA Weightlifting Masters National Championships Powered by Rogue Fitness"
            ));
            aliases.push(format!("The {year} National University Championships"));
        }
        None => {}
    }

    aliases
}

pub(crate) const SPONSOR_WORDS: &[&str] = &["nike"];

pub(crate) fn series_name(meet: &str) -> String {
    let normalized = folded_words(meet);
    let words: Vec<&str> = normalized.split_whitespace().collect();
    let mut kept = Vec::new();
    for (index, word) in words.iter().enumerate() {
        if matches!(*word, "powered" | "presented" | "sponsored")
            && words.get(index + 1) == Some(&"by")
        {
            break;
        }
        if *word == "the" || is_year(word) || SPONSOR_WORDS.contains(word) {
            continue;
        }
        kept.push(*word);
    }
    kept.join(" ")
}

pub(crate) fn year_of(date: &str) -> &str {
    date.get(..4).unwrap_or(date)
}

pub(crate) fn result_year(row: &LiftingResults) -> String {
    year_of(&row.date).to_string()
}

pub(crate) fn editions_by_year(rows: Vec<LiftingResults>) -> BTreeMap<String, Vec<LiftingResults>> {
    let mut years: BTreeMap<String, Vec<LiftingResults>> = BTreeMap::new();
    for row in rows {
        years.entry(result_year(&row)).or_default().push(row);
    }
    years
}

fn is_year(word: &str) -> bool {
    word.len() == 4 && word.bytes().all(|byte| byte.is_ascii_digit())
}

fn national_event(normalized: &str) -> Option<NationalEvent> {
    if normalized.contains("masters national championships")
        && normalized.contains("national university championships")
    {
        Some(NationalEvent::MastersAndUniversity)
    } else if normalized.contains("usa weightlifting national championships") {
        Some(NationalEvent::NationalChampionships)
    } else {
        None
    }
}

fn is_national_championships_result(normalized: &str) -> bool {
    normalized.contains("usa weightlifting national championships")
        || normalized.contains("national junior championships")
        || normalized.contains("national youth championships")
}

fn is_masters_or_university_result(normalized: &str) -> bool {
    normalized.contains("weightlifting masters national championships")
        || normalized.contains("national university championships")
}

fn meet_year(normalized: &str) -> Option<&str> {
    normalized.split_whitespace().find(|token| is_year(token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_names_ignore_case_whitespace_and_punctuation() {
        assert!(equivalent_meets(
            "2026 VIRUS Weightlifting Series 1",
            " 2026 Virus Weightlifting Series 1 "
        ));
        assert!(equivalent_meets("BrewCity Open 11.", "BrewCity Open 11"));
    }

    #[test]
    fn national_week_registration_matches_split_junior_and_youth_results() {
        let registration =
            "2026 USA Weightlifting National Championships, Powered by Rogue Fitness";

        assert!(equivalent_meets(
            registration,
            "The 2026 National Junior Championships, Powered by Rogue Fitness"
        ));
        assert!(equivalent_meets(
            registration,
            "The 2026 National Youth Championships, Powered by Rogue Fitness"
        ));
    }

    #[test]
    fn masters_and_university_registration_matches_both_result_meets() {
        let registration =
            "2026 Masters National Championships & National University Championships";

        assert!(equivalent_meets(
            registration,
            "The 2026 USA Weightlifting Masters National Championships Powered by Rogue Fitness"
        ));
        assert!(equivalent_meets(
            registration,
            "The 2026 National University Championships"
        ));
    }

    #[test]
    fn national_event_families_and_years_do_not_leak_into_each_other() {
        let nationals = "2026 USA Weightlifting National Championships, Powered by Rogue Fitness";
        let masters = "2026 Masters National Championships & National University Championships";

        assert!(!equivalent_meets(
            nationals,
            "The 2026 National University Championships"
        ));
        assert!(!equivalent_meets(
            masters,
            "The 2026 National Junior Championships, Powered by Rogue Fitness"
        ));
        assert!(!equivalent_meets(
            nationals,
            "The 2025 National Junior Championships, Powered by Rogue Fitness"
        ));
    }

    #[test]
    fn series_names_ignore_the_year_the_and_sponsors() {
        assert_eq!(
            series_name("The 2025 DMV WSO Championships"),
            series_name("2024 DMV WSO Championships")
        );
        assert_eq!(
            series_name("2025 Indiana WSO Championship"),
            series_name("Indiana WSO Championship 2024")
        );
        assert_eq!(
            series_name("The 2025 Gator Weightlifting Winter Open (NUQ)"),
            series_name("The Gator Weightlifting Winter Open 2024 (NUQ)")
        );
        assert_eq!(
            series_name("2025 USA Weightlifting National Championships, Powered by Rogue Fitness"),
            "usa weightlifting national championships"
        );
        assert_eq!(
            series_name("The 2024 Nike USA Weightlifting National Championships, powered by Rogue"),
            "usa weightlifting national championships"
        );
        assert_ne!(
            series_name("2023 DMV WSO Championships and Fall Brawl"),
            series_name("2024 DMV WSO Championships")
        );
    }

    #[test]
    fn composed_and_decomposed_accents_are_one_series() {
        assert_eq!(
            series_name("2025 Café Open"),
            series_name("2024 Cafe\u{301} Open")
        );
        assert_eq!(series_name("2025 CAFÉ OPEN"), "café open");
        assert!(equivalent_meets("2025 Café Open", "2025 Cafe\u{301} open"));
    }

    #[test]
    fn one_meet_name_splits_into_editions_by_year() {
        use crate::utils::stats::tests::row;
        let lift = |name: &str, date: &str| {
            row(
                name,
                date,
                "Testify Leprechaun Lift-off",
                "Open Men's 89kg",
                88.0,
                [100.0, 0.0, 0.0],
                [120.0, 0.0, 0.0],
            )
        };
        let years = editions_by_year(vec![
            lift("A", "2024-03-16"),
            lift("B", "2018-03-10"),
            lift("C", "2024-03-16"),
        ]);
        assert_eq!(years.keys().collect::<Vec<_>>(), ["2018", "2024"]);
        assert_eq!(years["2024"].len(), 2);
    }

    #[test]
    fn aliases_include_the_exact_meet_and_only_its_split_event_names() {
        let meet = "2026 Masters National Championships & National University Championships";
        let aliases = result_meet_aliases(meet);

        assert_eq!(aliases.len(), 3);
        assert_eq!(aliases[0], meet);
        assert!(
            aliases
                .iter()
                .any(|alias| alias.contains("Masters National"))
        );
        assert!(
            aliases
                .iter()
                .any(|alias| alias.contains("National University"))
        );
        assert!(!aliases.iter().any(|alias| alias.contains("Junior")));
    }
}
