use super::*;
use crate::utils::error::Result;
use meetcal_wire::envelope::sent_or_null;
use serde::Deserialize;

pub(super) const AGE_GROUP: &str = "ageGroups:mine";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub(crate) enum MinorAgeGroup {
    #[serde(rename = "under13")]
    Under13,
    #[serde(rename = "13to17")]
    From13To17,
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
pub(super) struct AgeGroupAnswer {
    #[serde(deserialize_with = "sent_or_null")]
    pub(super) group: Option<MinorAgeGroup>,
}

pub(crate) async fn account_age_group() -> Result<Option<MinorAgeGroup>> {
    let answer: AgeGroupAnswer = signed_in_call(Endpoint::Query, AGE_GROUP, NoArgs {}).await??;
    Ok(answer.group)
}
