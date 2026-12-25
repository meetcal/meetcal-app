use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Meet {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) federation: String,
    pub(crate) status: String,
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) time_zone: String,
    pub(crate) venue_name: String,
    pub(crate) venue_street: String,
    pub(crate) venue_city: String,
    pub(crate) venue_state: String,
    pub(crate) venue_zip: String,
    pub(crate) venue_map_pdf_url: Option<String>,
    pub(crate) venue_map_apple_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct ScheduleRow {
    pub(crate) date: String,
    pub(crate) session_id: f64,
    pub(crate) platform: String,
    pub(crate) weigh_in_time: String,
    pub(crate) start_time: String,
    pub(crate) weight_class: String,
}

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
    pub(crate) next: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct MeetName {
    pub(crate) meet: String,
}
