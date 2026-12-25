use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct Standards {
    pub(crate) weight_class: String,
    pub(crate) standard_a: f64,
    #[serde(default)]
    pub(crate) standard_b: Option<f64>,
    pub(crate) age_category: String,
    pub(crate) gender: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QualifyingTotal {
    pub(crate) federation: Option<String>,
    pub(crate) qualifying_total: f64,
    #[serde(default)]
    pub(crate) invitation_total: Option<f64>,
    pub(crate) event_name: String,
    pub(crate) gender: String,
    pub(crate) age_category: String,
    pub(crate) weight_class: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QualifyingTotalCategory {
    pub(crate) event_name: String,
    pub(crate) gender: String,
    pub(crate) age_category: String,
}
