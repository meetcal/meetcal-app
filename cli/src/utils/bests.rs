use std::collections::HashMap;

use anyhow::Result;
use chrono::{Datelike, NaiveDate, Utc};
use meetcal_wire::answers::Athlete;
use serde_json::{Value, json};

use crate::types::meets::{Bests, NamedBests};
use crate::utils::backend::{queries, query_each};
use crate::utils::format::number;

pub(crate) const YEAR_BESTS_YEARS: i32 = 1;

pub(crate) const NAMES_PER_BESTS_READ: usize = 100;

pub(crate) fn cutoff_date(today: NaiveDate, years: i32) -> String {
    let year = today.year() - years;
    today
        .with_year(year)
        .or_else(|| NaiveDate::from_ymd_opt(year, 3, 1))
        .unwrap_or(today)
        .format("%Y-%m-%d")
        .to_string()
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Entrant {
    pub(crate) name: String,
    pub(crate) member_id: String,
}

impl Entrant {
    pub(crate) fn of(athlete: &Athlete) -> Self {
        Self {
            name: athlete.name.clone(),
            member_id: athlete.member_id.clone(),
        }
    }
}

fn bests_request(entrants: &[Entrant], cutoff: &str) -> Value {
    let names: Vec<_> = entrants.iter().map(|entrant| &entrant.name).collect();
    let memberships: Vec<_> = entrants
        .iter()
        .filter(|entrant| !entrant.member_id.trim().is_empty())
        .map(|entrant| json!({ "name": entrant.name, "memberId": entrant.member_id }))
        .collect();
    json!({ "names": names, "memberships": memberships, "cutoffDate": cutoff })
}

fn bests_of(entrants: &[Entrant], rows: &[NamedBests]) -> HashMap<Entrant, Bests> {
    entrants
        .iter()
        .filter_map(|entrant| {
            let row = rows.iter().find(|row| row.name == entrant.name)?;
            let own = row
                .entrants
                .iter()
                .find(|own| own.member_id == entrant.member_id);
            Some((entrant.clone(), own.map_or(row.bests, |own| own.bests)))
        })
        .collect()
}

pub(crate) async fn year_bests(entrants: &[Entrant]) -> Result<HashMap<Entrant, Bests>> {
    let cutoff = cutoff_date(Utc::now().date_naive(), YEAR_BESTS_YEARS);
    let batches = entrants.chunks(NAMES_PER_BESTS_READ);
    let requests = batches
        .clone()
        .map(|batch| bests_request(batch, &cutoff))
        .collect();
    let answers = query_each(queries::BESTS, requests).await?;
    Ok(batches
        .zip(&answers)
        .flat_map(|(batch, rows)| bests_of(batch, rows))
        .collect())
}

pub(crate) fn bests_shown(bests: Option<&Bests>) -> String {
    let Some(bests) = bests else {
        return String::new();
    };
    let lifts = [bests.best_snatch, bests.best_cj, bests.best_total];
    if lifts.iter().all(|lift| *lift <= 0.0) {
        return String::new();
    }
    lifts
        .map(|lift| {
            if lift > 0.0 {
                number(lift)
            } else {
                String::new()
            }
        })
        .join(" / ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use meetcal_wire::testing::fixture;

    #[test]
    fn cutoff_is_the_same_day_a_year_earlier() {
        let today = NaiveDate::from_ymd_opt(2026, 9, 28).unwrap();
        assert_eq!(cutoff_date(today, 1), "2025-09-28");
        let leap_day = NaiveDate::from_ymd_opt(2028, 2, 29).unwrap();
        assert_eq!(cutoff_date(leap_day, 1), "2027-03-01");
    }

    #[test]
    fn lifters_who_share_a_name_each_get_their_own_bests() {
        let entrant = |name: &str, member_id: &str| Entrant {
            name: name.into(),
            member_id: member_id.into(),
        };
        let entrants = [
            entrant("Jordan Twin", "100005"),
            entrant("Jordan Twin", "100006"),
            entrant("Unknown Fixture", ""),
        ];
        let request = bests_request(&entrants, "2026-01-01");
        assert_eq!(request["memberships"].as_array().map(Vec::len), Some(2));
        let answers = fixture("results:bests")
            .sometimes_omitting(&["entrants"])
            .read(queries::BESTS);
        let rows = answers
            .iter()
            .find(|rows| rows.iter().any(|row| !row.entrants.is_empty()))
            .expect("an answer for a shared name");
        let bests = bests_of(&entrants[..2], rows);
        assert_eq!(bests[&entrants[0]].best_total, 0.0);
        assert_eq!(bests[&entrants[1]].best_total, 150.0);
    }

    #[test]
    fn bests_showns_show_the_three_lifts() {
        let bests = Bests {
            best_snatch: 95.0,
            best_cj: 120.0,
            best_total: 215.0,
        };
        assert_eq!(bests_shown(Some(&bests)), "95 / 120 / 215");
        assert_eq!(bests_shown(Some(&Bests::default())), "");
        assert_eq!(bests_shown(None), "");
    }
}
