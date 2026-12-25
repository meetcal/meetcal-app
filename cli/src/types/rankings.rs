use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct Rankings {
    pub(crate) ranking: f64,
    pub(crate) name: String,
    pub(crate) weight_class: String,
    pub(crate) percent_a: f64,
    pub(crate) total: f64,
    pub(crate) meet: String,
    pub(crate) gender: String,
    pub(crate) age_category: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct NatRanking {
    pub(crate) rank: f64,
    pub(crate) name: String,
    pub(crate) total: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct NatRankingYear {
    pub(crate) rank: f64,
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) total: f64,
}
