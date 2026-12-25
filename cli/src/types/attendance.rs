use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Edition {
    pub(crate) year: Option<String>,
    pub(crate) meet: String,
    pub(crate) lifters: usize,
    pub(crate) registrations: usize,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) first_date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) last_date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) start_date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) end_date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) status: Option<String>,
    pub(crate) results_titles: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct MatchingNames {
    pub(crate) meets: Vec<String>,
    pub(crate) count: usize,
}
