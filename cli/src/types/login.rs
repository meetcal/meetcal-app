use meetcal_wire::envelope::whole_number;
use serde::Deserialize;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Started {
    pub(crate) device_code: String,
    pub(crate) user_code: String,
    pub(crate) verification_url: String,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) expires_at: i64,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) interval: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issued {
    pub(crate) token: String,
    pub(crate) token_id: String,
    #[serde(deserialize_with = "whole_number")]
    pub(crate) expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum PollAnswer {
    Pending,
    SlowDown,
    Denied,
    Expired,
    Collected,
    Approved(Issued),
}
