use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct ClubMeetStats {
    pub(crate) total_athletes: usize,
    pub(crate) gold_medals: usize,
    pub(crate) silver_medals: usize,
    pub(crate) bronze_medals: usize,
    pub(crate) total_prs: usize,
    pub(crate) perfect_6_for_6: usize,
    pub(crate) total_weight_lifted: f64,
    pub(crate) snatch_make_rate: usize,
    pub(crate) cj_make_rate: usize,
    pub(crate) combined_make_rate: usize,
    pub(crate) athlete_results: Vec<AthleteMeetResult>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct AthleteMeetResult {
    pub(crate) name: String,
    pub(crate) weight_class: String,
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total: f64,
    pub(crate) body_weight: f64,
    pub(crate) snatch_medal: Option<String>,
    pub(crate) cj_medal: Option<String>,
    pub(crate) total_medal: Option<String>,
    pub(crate) is_pr: bool,
    pub(crate) perfect_lifts: bool,
}
