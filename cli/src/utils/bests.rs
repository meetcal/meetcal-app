use std::collections::HashMap;

use anyhow::Result;
use chrono::{Datelike, NaiveDate, Utc};
use serde_json::json;

use crate::types::meets::NamedBests;
use crate::utils::backend::{queries, query_each};
use crate::utils::format::kg;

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

pub(crate) fn bests_cell(bests: Option<&NamedBests>) -> String {
    match bests {
        Some(bests) if bests.best_total > 0.0 || bests.best_snatch > 0.0 || bests.best_cj > 0.0 => {
            format!(
                "{} / {} / {}",
                kg(bests.best_snatch),
                kg(bests.best_cj),
                kg(bests.best_total)
            )
        }
        _ => String::new(),
    }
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
    fn bests_cells_show_the_three_lifts() {
        let bests = NamedBests {
            name: "Ada".to_string(),
            best_snatch: 95.0,
            best_cj: 120.0,
            best_total: 215.0,
        };
        assert_eq!(bests_cell(Some(&bests)), "95 / 120 / 215");
        let none = NamedBests {
            best_snatch: 0.0,
            best_cj: 0.0,
            best_total: 0.0,
            ..bests
        };
        assert_eq!(bests_cell(Some(&none)), "");
        assert_eq!(bests_cell(None), "");
    }
}
