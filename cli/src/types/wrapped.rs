use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct SearchResponse {
    pub(crate) suggestions: Vec<String>,
}

#[derive(Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WrappedStats {
    pub(crate) total_weight_lifted: f64,
    pub total_meets: usize,
    pub(crate) make_percentage: f64,
    pub(crate) best_snatch: f64,
    pub(crate) best_clean_jerk: f64,
    pub best_total: f64,
    pub(crate) average_total: f64,
    pub(crate) top_meet: Option<String>,
    pub(crate) improvement_from_first: Option<f64>,
    pub longest_make_streak: usize,
    pub favorite_attempt: Option<usize>,
    pub(crate) year_rank: String,
}

#[derive(Debug, Deserialize, PartialEq)]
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
