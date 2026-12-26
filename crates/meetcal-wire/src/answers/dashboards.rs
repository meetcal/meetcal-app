use serde::Deserialize;

use crate::envelope::sent_or_null;
use crate::weight_class::ClassLabel;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct MeetStats {
    pub total_athletes: usize,
    pub gold_medals: usize,
    pub silver_medals: usize,
    pub bronze_medals: usize,
    pub total_prs: usize,
    pub perfect_6_for_6: usize,
    pub total_weight_lifted: f64,
    pub snatch_make_rate: usize,
    pub cj_make_rate: usize,
    pub combined_make_rate: usize,
    pub snatch_attempts: usize,
    pub cj_attempts: usize,
    pub athlete_results: Vec<AthleteMeetResult>,
}

impl MeetStats {
    pub fn snatch_rate(&self) -> Option<usize> {
        (self.snatch_attempts > 0).then_some(self.snatch_make_rate)
    }

    pub fn cj_rate(&self) -> Option<usize> {
        (self.cj_attempts > 0).then_some(self.cj_make_rate)
    }

    pub fn combined_rate(&self) -> Option<usize> {
        (self.snatch_attempts + self.cj_attempts > 0).then_some(self.combined_make_rate)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct AthleteMeetResult {
    pub name: String,
    pub weight_class: ClassLabel,
    pub snatch_best: f64,
    pub cj_best: f64,
    pub total: f64,
    pub body_weight: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub snatch_medal: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub cj_medal: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub total_medal: Option<String>,
    pub is_pr: bool,
    pub perfect_lifts: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct WsoMeetStats {
    #[serde(flatten)]
    pub stats: MeetStats,
    #[serde(deserialize_with = "sent_or_null")]
    pub meet_athletes: Option<usize>,
    pub wso_coverage: WsoCoverage,
    pub members: Vec<WsoMember>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct WsoMember {
    pub name: String,
    pub gender: String,
    pub weight_class: ClassLabel,
    pub club: String,
    pub entry_total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub snatch_best: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub cj_best: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub total: Option<f64>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WsoCoverage {
    None,
    Partial,
    Full,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::queries;
    use crate::testing::fixture;

    #[test]
    fn a_clubs_and_a_wsos_stats_read_the_servers_answers() {
        let club = fixture("reference:clubMeetStats").read(queries::CLUB_MEET_STATS);
        let shapes: Vec<_> = club
            .iter()
            .map(|stats| (stats.total_athletes, stats.athlete_results.len()))
            .collect();
        assert_eq!(shapes, [(3, 3)]);
        let wso = fixture("reference:wsoMeetStats").read(queries::WSO_MEET_STATS);
        let shapes: Vec<_> = wso
            .iter()
            .map(|answer| {
                (
                    answer.stats.total_athletes,
                    answer.stats.athlete_results.len(),
                    answer.meet_athletes,
                    answer.wso_coverage,
                    answer.members.len(),
                )
            })
            .collect();
        assert_eq!(
            shapes,
            [
                (2, 2, Some(3), WsoCoverage::Partial, 2),
                (1, 0, Some(3), WsoCoverage::Partial, 1),
            ]
        );
    }
}
