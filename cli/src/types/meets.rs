use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Bests {
    pub(crate) best_snatch: f64,
    pub(crate) best_cj: f64,
    pub(crate) best_total: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct NamedBests {
    pub(crate) name: String,
    #[serde(flatten)]
    pub(crate) bests: Bests,
    #[serde(default)]
    pub(crate) entrants: Vec<EntrantBests>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct EntrantBests {
    pub(crate) member_id: String,
    #[serde(flatten)]
    pub(crate) bests: Bests,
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
