use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Medals {
    pub(crate) gold: usize,
    pub(crate) silver: usize,
    pub(crate) bronze: usize,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct GroupYear {
    pub(crate) year: String,
    pub(crate) athletes: usize,
    pub(crate) meets: usize,
    pub(crate) results: usize,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) make_rate: Option<f64>,
    pub(crate) weight_lifted: f64,
    pub(crate) best_snatch: f64,
    pub(crate) best_cj: f64,
    pub(crate) best_total: f64,
    pub(crate) average_total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) top_meet: Option<String>,
    pub(crate) total_prs: usize,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) medals: Option<Medals>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct GroupLifter {
    pub(crate) name: String,
    pub(crate) best_total: f64,
    pub(crate) age: String,
    pub(crate) date: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) best_sinclair: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) best_qpoints: Option<f64>,
    pub(crate) results: usize,
    pub(crate) first: String,
    pub(crate) latest: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct GroupYears {
    pub(crate) years: Vec<GroupYear>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) top_lifters: Option<Vec<GroupLifter>>,
}
