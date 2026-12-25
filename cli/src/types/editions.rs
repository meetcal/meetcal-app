use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct EditionSummary {
    pub(crate) meet: String,
    pub(crate) year: String,
    pub(crate) summary: MeetSummary,
}

impl From<EditionAnswer> for EditionSummary {
    fn from(answer: EditionAnswer) -> Self {
        EditionSummary {
            meet: answer.meet,
            year: answer.year,
            summary: MeetSummary {
                athletes: answer.athletes,
                bomb_outs: answer.bomb_outs,
                average_total: answer.average_total,
                make_rate: answer.make_rate,
                best_sinclair: answer.best_sinclair.pair(),
                best_qpoints: answer.best_qpoints.pair(),
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MeetSummary {
    pub(crate) athletes: usize,
    pub(crate) bomb_outs: usize,
    pub(crate) average_total: Option<f64>,
    pub(crate) make_rate: Option<f64>,
    pub(crate) best_sinclair: [Option<(f64, String)>; 2],
    pub(crate) best_qpoints: [Option<(f64, String)>; 2],
}

#[derive(Debug, Deserialize)]
pub(crate) struct ScoredAthlete {
    pub(crate) score: f64,
    pub(crate) name: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct BestByGender {
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) men: Option<ScoredAthlete>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) women: Option<ScoredAthlete>,
}

impl BestByGender {
    fn pair(self) -> [Option<(f64, String)>; 2] {
        [self.men, self.women].map(|best| best.map(|best| (best.score, best.name)))
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct EditionAnswer {
    pub(crate) meet: String,
    pub(crate) year: String,
    pub(crate) athletes: usize,
    pub(crate) bomb_outs: usize,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) average_total: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) make_rate: Option<f64>,
    pub(crate) best_sinclair: BestByGender,
    pub(crate) best_qpoints: BestByGender,
}
