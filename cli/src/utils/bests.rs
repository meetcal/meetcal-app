use std::collections::HashMap;

use anyhow::Result;
use chrono::{Datelike, NaiveDate, Utc};
use serde_json::json;

use crate::types::meets::NamedBests;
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

pub(crate) async fn year_bests(names: &[String]) -> Result<HashMap<String, NamedBests>> {
    let cutoff = cutoff_date(Utc::now().date_naive(), YEAR_BESTS_YEARS);
    let batches = names
        .chunks(NAMES_PER_BESTS_READ)
        .map(|batch| json!({ "names": batch, "cutoffDate": cutoff }))
        .collect();
    let mut bests = HashMap::new();
    for rows in query_each::<Vec<NamedBests>>(queries::BESTS, batches).await? {
        for row in rows {
            bests.insert(row.name.clone(), row);
        }
    }
    Ok(bests)
}

pub(crate) fn bests_shown(bests: Option<&NamedBests>) -> String {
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

    #[test]
    fn cutoff_is_the_same_day_a_year_earlier() {
        let today = NaiveDate::from_ymd_opt(2026, 9, 28).unwrap();
        assert_eq!(cutoff_date(today, 1), "2025-09-28");
        let leap_day = NaiveDate::from_ymd_opt(2028, 2, 29).unwrap();
        assert_eq!(cutoff_date(leap_day, 1), "2027-03-01");
    }

    #[test]
    fn bests_showns_show_the_three_lifts() {
        let bests = NamedBests {
            name: "Ada".to_string(),
            best_snatch: 95.0,
            best_cj: 120.0,
            best_total: 215.0,
        };
        assert_eq!(bests_shown(Some(&bests)), "95 / 120 / 215");
        let none = NamedBests {
            best_snatch: 0.0,
            best_cj: 0.0,
            best_total: 0.0,
            ..bests
        };
        assert_eq!(bests_shown(Some(&none)), "");
        assert_eq!(bests_shown(None), "");
    }
}
