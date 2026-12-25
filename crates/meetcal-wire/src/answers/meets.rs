use serde::Deserialize;

use crate::envelope::sent_or_null;
use crate::weight_class::ClassLabel;

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Meet {
    pub name: String,
    pub federation: String,
    pub status: String,
    pub start_date: String,
    pub end_date: String,
    pub time_zone: String,
    pub venue_name: String,
    pub venue_street: String,
    pub venue_city: String,
    pub venue_state: String,
    pub venue_zip: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub venue_map_pdf_url: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub venue_map_apple_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct ScheduleRow {
    pub date: String,
    pub session_id: f64,
    pub platform: String,
    pub weigh_in_time: String,
    pub start_time: String,
    pub weight_class: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Athlete {
    pub member_id: String,
    pub name: String,
    pub age: f64,
    pub club: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub wso: Option<String>,
    pub gender: String,
    pub weight_class: ClassLabel,
    pub entry_total: f64,
    pub adaptive: bool,
    #[serde(deserialize_with = "sent_or_null")]
    pub session_number: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub session_platform: Option<String>,
}

#[cfg(test)]
mod tests {
    use crate::query::queries;
    use crate::testing::fixture;

    #[test]
    fn the_meet_lists_read_the_servers_answers() {
        let upcoming = fixture("meets:list").read(queries::UPCOMING_MEETS);
        let maps: Vec<_> = upcoming
            .iter()
            .flatten()
            .map(|meet| {
                (
                    meet.venue_map_pdf_url.is_some(),
                    meet.venue_map_apple_url.is_some(),
                )
            })
            .collect();
        assert_eq!(maps, [(false, false), (true, true)]);
        let completed = fixture("meets:completed").read(queries::COMPLETED_MEETS);
        assert_eq!(completed.concat().len(), 1);
    }

    #[test]
    fn a_meets_schedule_and_roster_read_the_servers_answers() {
        let schedule = fixture("meets:schedule").read(queries::MEET_SCHEDULE);
        assert_eq!(schedule.concat().len(), 2);
        let roster = fixture("meets:athletes").read(queries::MEET_ATHLETES);
        let seated: Vec<_> = roster
            .iter()
            .flatten()
            .map(|athlete| (athlete.wso.is_some(), athlete.session_number))
            .collect();
        assert_eq!(
            seated,
            [(true, Some(1.0)), (false, Some(2.0)), (false, None)]
        );
    }
}
