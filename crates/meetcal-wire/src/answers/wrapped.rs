use serde::{Deserialize, Serialize};

use crate::envelope::sent_or_null;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WrappedRequest {
    pub query: String,
    pub year: i32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    picked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    picked_year: Option<i32>,
}

impl WrappedRequest {
    pub fn new(query: &str, year: i32, selected: Option<i32>) -> Self {
        Self {
            query: query.to_owned(),
            year,
            picked: selected.is_some(),
            picked_year: selected.filter(|original| *original != year),
        }
    }

    pub fn is_choice(query: &str) -> bool {
        query.contains(" · ")
    }

    pub fn selection_year(&self) -> Option<i32> {
        self.picked.then_some(self.picked_year.unwrap_or(self.year))
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WrappedStats {
    pub total_weight_lifted: f64,
    pub total_meets: usize,
    pub make_percentage: f64,
    pub attempts_taken: usize,
    pub best_snatch: f64,
    pub best_clean_jerk: f64,
    pub best_total: f64,
    pub average_total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub top_meet: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub improvement_from_first: Option<f64>,
    pub longest_make_streak: usize,
    #[serde(deserialize_with = "sent_or_null")]
    pub favorite_attempt: Option<usize>,
    pub year_rank: String,
}

impl WrappedStats {
    pub fn make_rate(&self) -> Option<f64> {
        (self.attempts_taken > 0).then_some(self.make_percentage)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WrappedAnswer {
    Athlete {
        name: String,
        stats: WrappedStats,
    },
    Ambiguous {
        names: Vec<String>,
        truncated: bool,
    },
    Narrow,
    TooManyResults {
        name: String,
    },
    #[serde(rename = "none")]
    NoResults {
        suggestions: Vec<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::queries;
    use crate::testing::fixture;

    #[test]
    fn every_kind_of_wrapped_answer_reads_the_servers_answer() {
        let answers = fixture("results:wrapped").read(queries::WRAPPED);
        let kinds: Vec<_> = answers
            .iter()
            .map(|answer| match answer {
                WrappedAnswer::Athlete { .. } => "athlete",
                WrappedAnswer::Ambiguous { .. } => "ambiguous",
                WrappedAnswer::Narrow => "narrow",
                WrappedAnswer::TooManyResults { .. } => "tooManyResults",
                WrappedAnswer::NoResults { .. } => "none",
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "athlete",
                "ambiguous",
                "athlete",
                "none",
                "tooManyResults",
                "narrow",
                "none",
                "ambiguous",
                "athlete",
            ]
        );
        let [
            ..,
            WrappedAnswer::Ambiguous { names, .. },
            WrappedAnswer::Athlete { name, stats },
        ] = answers.as_slice()
        else {
            panic!("Missing shared name and selection");
        };
        assert!(names.iter().all(|label| WrappedRequest::is_choice(label)));
        assert!(!WrappedRequest::is_choice(name));
        assert!(
            names
                .iter()
                .any(|label| label == "Jordan Twin · Carolina · Masters")
        );
        assert_eq!(name, "Jordan Twin");
        assert_eq!(stats.total_meets, 2);
        assert_eq!(stats.improvement_from_first, Some(34.0));
    }
}
