use serde::Deserialize;

#[derive(Debug, Deserialize, PartialEq)]
pub(crate) struct EliteRow {
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) meet: String,
    pub(crate) division: String,
    pub(crate) group: String,
    pub(crate) age: i64,
    pub(crate) body_weight: f64,
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total: f64,
    pub(crate) score: f64,
    #[serde(default)]
    pub(crate) weight_class: Option<String>,
    #[serde(default)]
    pub(crate) standard_a: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct EliteRanking {
    pub(crate) men: Vec<EliteRow>,
    pub(crate) women: Vec<EliteRow>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct EliteLists {
    pub(crate) overall: EliteRanking,
    pub(crate) youth: EliteRanking,
    pub(crate) junior: EliteRanking,
    pub(crate) senior: EliteRanking,
    pub(crate) masters: EliteRanking,
}

#[derive(Debug, Deserialize)]
pub(crate) struct EliteAnswer {
    pub(crate) members: i64,
    pub(crate) lists: EliteLists,
}
