use serde::de::Error;
use serde::{Deserialize, Deserializer};

use crate::envelope::sent_or_null;

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct LiftingResult {
    pub federation: String,
    pub meet: String,
    pub date: String,
    pub name: String,
    #[serde(default)]
    pub lifter_id: Option<String>,
    #[serde(default)]
    pub performance_id: Option<usize>,
    pub age: String,
    pub body_weight: f64,
    pub snatch1: f64,
    pub snatch2: f64,
    pub snatch3: f64,
    pub snatch_best: f64,
    pub cj1: f64,
    pub cj2: f64,
    pub cj3: f64,
    pub cj_best: f64,
    pub total: f64,
    pub adaptive: bool,
}

impl LiftingResult {
    pub fn attempts(&self) -> [f64; 6] {
        [
            self.snatch1,
            self.snatch2,
            self.snatch3,
            self.cj1,
            self.cj2,
            self.cj3,
        ]
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct AthleteSearchResponse {
    pub suggestions: Vec<String>,
    pub results: Vec<LiftingResult>,
    pub truncated: bool,
    #[serde(deserialize_with = "sent_or_null")]
    pub choice: Option<AthleteChoice>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AthleteChoice {
    Athlete { name: String },
    Ambiguous { names: Vec<String>, truncated: bool },
    None,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct ByLift<T> {
    pub snatch: T,
    pub cj: T,
    pub total: T,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct PrMarks {
    pub set: ByLift<Vec<usize>>,
    #[serde(deserialize_with = "sent_or_null_by_lift")]
    pub current: ByLift<Option<usize>>,
}

fn sent_or_null_by_lift<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<ByLift<Option<usize>>, D::Error> {
    #[derive(Deserialize)]
    struct Current {
        #[serde(deserialize_with = "sent_or_null")]
        snatch: Option<usize>,
        #[serde(deserialize_with = "sent_or_null")]
        cj: Option<usize>,
        #[serde(deserialize_with = "sent_or_null")]
        total: Option<usize>,
    }
    let Current { snatch, cj, total } = Current::deserialize(deserializer)?;
    Ok(ByLift { snatch, cj, total })
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct LifterCard {
    pub id: String,
    pub name: String,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct LifterChoice {
    #[serde(flatten)]
    pub lifter: LifterCard,
    pub results: usize,
    pub latest_date: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AthleteAnswer {
    Results {
        #[serde(deserialize_with = "sent_or_null")]
        lifter: Option<LifterCard>,
        #[serde(rename = "json", deserialize_with = "written_out")]
        rows: Vec<LiftingResult>,
        prs: PrMarks,
    },
    Choose {
        name: String,
        lifters: Vec<LifterChoice>,
        other_results: usize,
    },
}

fn written_out<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<LiftingResult>, D::Error> {
    serde_json::from_str(&String::deserialize(deserializer)?).map_err(D::Error::custom)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::queries;
    use crate::testing::fixture;

    #[test]
    fn a_meets_results_read_the_servers_answers() {
        let results = fixture("results:byMeet").read(queries::MEET_RESULTS);
        let rows = results.concat();
        assert!(!rows.is_empty() && rows.iter().all(|row| !row.name.is_empty()));
        assert_eq!(rows[0].total, 184.0);
        assert_eq!(rows[0].attempts()[..3], [78.0, -82.0, 82.0]);
    }

    #[test]
    fn an_athletes_history_reads_the_servers_answers() {
        let answers = fixture("results:athlete").read(queries::ATHLETE);
        let shapes: Vec<_> = answers
            .iter()
            .map(|answer| match answer {
                AthleteAnswer::Choose {
                    lifters,
                    other_results,
                    ..
                } => (lifters.len(), *other_results, None),
                AthleteAnswer::Results { lifter, rows, prs } => {
                    let id = lifter.as_ref().map(|lifter| lifter.id.as_str());
                    (rows.len(), 0, id.zip(prs.current.total))
                }
            })
            .collect();
        assert_eq!(
            shapes,
            [
                (2, 1, None),
                (1, 0, Some(("30003", 0))),
                (1, 0, None),
                (2, 0, Some(("30001", 0))),
                (2, 0, Some(("30001", 0))),
                (0, 0, None),
                (1, 0, Some(("bwl-150", 0))),
                (1, 0, Some(("bwl-150", 0))),
                (0, 0, None),
                (1, 0, None),
            ]
        );
    }

    #[test]
    fn a_history_whose_rows_are_not_a_lists_text_is_unreadable() {
        for rows in ["null", "7", r#""""#, r#""{}""#, r#""[{}]""#, "[]"] {
            let answer = format!(
                r#"{{"kind":"results","lifter":null,"json":{rows},"prs":{{"set":{{"snatch":[],"cj":[],"total":[]}},"current":{{"snatch":null,"cj":null,"total":null}}}}}}"#
            );
            assert!(
                serde_json::from_str::<AthleteAnswer>(&answer).is_err(),
                "{rows}"
            );
        }
    }

    #[test]
    fn a_search_reads_the_servers_answers() {
        let answers = fixture("results:search").read(queries::SEARCH);
        let suggestions: Vec<_> = answers
            .iter()
            .map(|answer| answer.suggestions.len())
            .collect();
        assert_eq!(suggestions, [0, 2, 1, 2, 0, 0, 0, 1, 1]);
        let shown = fixture("results:search")
            .without_hidden_federations()
            .read(queries::SEARCH);
        let choices: Vec<_> = shown
            .into_iter()
            .map(|answer| (answer.choice, answer.results.len()))
            .collect();
        let avery = || {
            Some(AthleteChoice::Athlete {
                name: "Avery Fixture".to_owned(),
            })
        };
        assert_eq!(
            choices,
            [
                (avery(), 1),
                (
                    Some(AthleteChoice::Ambiguous {
                        names: vec!["Avery Fixture".to_owned(), "Blake Fixture".to_owned()],
                        truncated: false,
                    }),
                    2
                ),
                (avery(), 1),
                (None, 0),
                (Some(AthleteChoice::None), 0),
                (None, 0),
            ]
        );
    }
}
