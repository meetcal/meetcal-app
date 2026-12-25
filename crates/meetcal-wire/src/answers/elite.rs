use std::collections::HashMap;

use serde::Deserialize;

use crate::elite::{ByList, EliteList, Method};
use crate::envelope::sent_or_null;
use crate::weight_class::ClassLabel;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct EliteAnswer {
    pub wso: String,
    pub from: String,
    pub to: String,
    pub members: usize,
    pub rankings: ByList<RankingsByMethod>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(transparent)]
pub struct RankingsByMethod(HashMap<String, EliteRanking>);

impl RankingsByMethod {
    pub fn get(&self, method: Method) -> Option<&EliteRanking> {
        self.0.get(method.value())
    }
}

impl FromIterator<(Method, EliteRanking)> for RankingsByMethod {
    fn from_iter<I: IntoIterator<Item = (Method, EliteRanking)>>(rankings: I) -> Self {
        let named = rankings
            .into_iter()
            .map(|(method, ranking)| (method.value().to_owned(), ranking));
        Self(named.collect())
    }
}

pub type ShownRanking<'a> = (EliteList, Method, Option<&'a EliteRanking>);

impl ByList<RankingsByMethod> {
    pub fn shown<'a>(&'a self, methods: &ByList<Method>) -> [ShownRanking<'a>; 5] {
        EliteList::ALL.map(|list| {
            let method = *methods.of(list);
            (list, method, self.of(list).get(method))
        })
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct EliteRanking {
    pub men: Vec<EliteRow>,
    pub women: Vec<EliteRow>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct EliteRow {
    pub name: String,
    pub date: String,
    pub meet: String,
    pub division: String,
    pub group: String,
    pub age: usize,
    pub body_weight: f64,
    pub snatch_best: f64,
    pub cj_best: f64,
    pub total: f64,
    pub score: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub weight_class: Option<ClassLabel>,
    #[serde(deserialize_with = "sent_or_null")]
    pub standard_a: Option<f64>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::actions;
    use crate::testing::fixture;
    use serde_json::json;

    #[test]
    fn elite_lists_read_the_servers_answer_by_every_method_they_offer() {
        let answers = fixture("results:wsoElite").read_action(actions::WSO_ELITE);
        assert_eq!(answers.len(), 1);
        for answer in answers {
            assert_eq!(answer.members, 2);
            for list in EliteList::ALL {
                for method in list.methods() {
                    let ranking = answer.rankings.of(list).get(*method);
                    assert!(ranking.is_some(), "{} by {}", list.key(), method.value());
                }
            }
            let overall = answer.rankings.overall.get(Method::PercentA).unwrap();
            assert_eq!(overall.women.len(), 1);
        }
    }

    #[test]
    fn a_method_only_the_server_knows_does_not_make_the_answer_unreadable() {
        let empty = json!({ "men": [], "women": [] });
        let rankings: ByList<RankingsByMethod> = serde_json::from_value(json!({
            "overall": { "percentA": empty, "futureScore": empty },
            "youth": { "percentA": empty },
            "junior": { "percentA": empty },
            "senior": { "percentA": empty },
            "masters": { "qmasters": empty },
        }))
        .unwrap();
        let mut methods = ByList::each(EliteList::default_method);
        assert!(
            rankings
                .shown(&methods)
                .iter()
                .all(|(_, _, ranking)| ranking.is_some())
        );
        methods.set(EliteList::Overall, Method::Sinclair);
        assert_eq!(
            rankings.shown(&methods)[0],
            (EliteList::Overall, Method::Sinclair, None)
        );
    }
}
