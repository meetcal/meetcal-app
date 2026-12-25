use std::collections::BTreeMap;

use crate::types::lifting_results::LiftingResults;
use crate::utils::folding::folded_words;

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

#[cfg(test)]
mod tests {
    use super::*;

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
}
