use serde::Deserialize;

use crate::envelope::sent_or_null;
use crate::weight_class::ClassLabel;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Standard {
    pub age_category: String,
    pub gender: String,
    pub weight_class: ClassLabel,
    pub standard_a: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub standard_b: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct QualifyingTotal {
    #[serde(deserialize_with = "sent_or_null")]
    pub federation: Option<String>,
    pub event_name: String,
    pub gender: String,
    pub age_category: String,
    pub weight_class: ClassLabel,
    pub qualifying_total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub invitation_total: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct QualifyingTotalCategory {
    pub event_name: String,
    pub gender: String,
    pub age_category: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct IntlRanking {
    pub meet: String,
    pub ranking: f64,
    pub name: String,
    pub weight_class: ClassLabel,
    pub total: f64,
    pub percent_a: f64,
    pub gender: String,
    pub age_category: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct NationalRanking {
    pub rank: usize,
    pub name: String,
    pub total: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct RankingInAYear {
    pub rank: usize,
    pub name: String,
    pub total: f64,
    pub date: String,
}

#[cfg(test)]
mod tests {
    use crate::query::queries;
    use crate::testing::fixture;

    #[test]
    fn standards_and_qualifying_totals_read_the_servers_answers() {
        let standards = fixture("reference:standards").read(queries::STANDARDS);
        let read: Vec<_> = standards
            .iter()
            .flatten()
            .map(|row| (row.standard_a > 0.0, row.standard_b.is_some()))
            .collect();
        assert_eq!(
            read,
            [
                (true, true),
                (true, true),
                (true, true),
                (true, true),
                (true, false)
            ]
        );
        let totals = fixture("reference:qualifyingTotals").read(queries::QUALIFYING_TOTALS);
        let invitations: Vec<_> = totals
            .iter()
            .flatten()
            .map(|row| row.invitation_total)
            .collect();
        assert_eq!(
            invitations,
            [None, None, None, None, Some(289.0), None, Some(289.0)]
        );
    }

    #[test]
    fn the_categories_read_the_servers_answers() {
        let records = fixture("reference:recordCategories").read(queries::RECORD_CATEGORIES);
        let types: Vec<_> = records
            .iter()
            .flatten()
            .map(|row| row.record_type.as_str())
            .collect();
        assert_eq!(types, ["USAW", "USAW", "BWL", "USAW", "USAW", "WCH"]);
        let totals = fixture("reference:qualifyingTotalCategories")
            .read(queries::QUALIFYING_TOTAL_CATEGORIES);
        let named = |events: &[_]| events.iter().all(|name: &String| !name.is_empty());
        let events: Vec<_> = totals
            .concat()
            .into_iter()
            .map(|row| row.event_name)
            .collect();
        assert!(!events.is_empty() && named(&events));
    }

    #[test]
    fn rankings_read_the_servers_answers() {
        let intl = fixture("reference:intlRankings").read(queries::INTL_RANKINGS);
        let percents: Vec<_> = intl.iter().flatten().map(|row| row.percent_a).collect();
        assert_eq!(percents, [104.5]);
        let national = fixture("reference:nationalRankings").read(queries::NATIONAL_RANKINGS);
        let tied: Vec<_> = national
            .iter()
            .flatten()
            .map(|row| (row.rank, row.total))
            .collect();
        assert_eq!(tied, [(1, 184.0); 3]);
        let by_year =
            fixture("reference:nationalRankingsByYear").read(queries::NATIONAL_RANKINGS_BY_YEAR);
        let dates: Vec<_> = by_year
            .iter()
            .flatten()
            .map(|row| (row.rank, row.date.as_str()))
            .collect();
        assert_eq!(dates, [(1, "2026-03-07"), (1, "2026-01-01")]);
    }
}
