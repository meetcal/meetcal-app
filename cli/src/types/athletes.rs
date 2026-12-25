use meetcal_wire::answers::Athlete;
use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct SeatedAthlete {
    #[serde(flatten)]
    pub(crate) athlete: Athlete,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) weigh_in_time: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) start_time: Option<String>,
}
