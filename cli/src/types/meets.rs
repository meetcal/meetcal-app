use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct NamedBests {
    pub(crate) name: String,
    pub(crate) best_snatch: f64,
    pub(crate) best_cj: f64,
    pub(crate) best_total: f64,
}

#[derive(Deserialize)]
pub(crate) struct NamesPage {
    pub(crate) json: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) next: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct MeetName {
    pub(crate) meet: String,
}
