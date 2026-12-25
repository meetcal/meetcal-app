use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct LeaderboardRow {
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) meet: String,
    pub(crate) age: String,
    pub(crate) federation: String,
    pub(crate) body_weight: f64,
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total: f64,
    pub(crate) sinclair: Option<f64>,
    pub(crate) qpoints: Option<f64>,
    pub(crate) value: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LeaderboardAnswer {
    pub(crate) rows: Vec<LeaderboardRow>,
    pub(crate) federations: Vec<String>,
}
