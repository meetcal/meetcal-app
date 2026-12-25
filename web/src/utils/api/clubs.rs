use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct ClubMeets {
    pub meets: Vec<ClubMeet>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct ClubMeet {
    pub meet: String,
    pub has_results: bool,
}
