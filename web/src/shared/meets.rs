use std::collections::HashSet;

use super::{loading::Load, models::UpcomingMeetsQuery};
use crate::utils::api::{queries, query, query_with};
use meetcal_wire::answers::Meet;

pub(crate) fn load_meet_catalog() -> Load<(), Vec<Meet>> {
    Load::new(
        || Some(()),
        |()| async {
            let (upcoming, completed) = futures::future::try_join(
                query_with(queries::UPCOMING_MEETS, &UpcomingMeetsQuery::current()),
                query(queries::COMPLETED_MEETS),
            )
            .await?;
            Ok(meet_catalog(&upcoming, &completed))
        },
    )
}

fn meet_catalog(upcoming: &[Meet], completed: &[Meet]) -> Vec<Meet> {
    let mut meets = upcoming
        .iter()
        .chain(completed)
        .cloned()
        .collect::<Vec<_>>();
    meets.sort_by(|left, right| {
        right
            .start_date
            .cmp(&left.start_date)
            .then_with(|| left.name.cmp(&right.name))
    });
    let mut seen = HashSet::new();
    meets.retain(|row| seen.insert(row.name.clone()));
    meets
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meet(name: &str, start_date: &str) -> Meet {
        Meet {
            name: name.to_owned(),
            start_date: start_date.to_owned(),
            ..Meet::default()
        }
    }

    #[test]
    fn meet_catalog_is_newest_first_and_deduplicated() {
        let upcoming = [meet("Older", "2026-01-01"), meet("Duplicate", "2026-02-01")];
        let completed = [
            meet("Duplicate", "2025-02-01"),
            meet("Newest", "2026-03-01"),
        ];
        let catalog = meet_catalog(&upcoming, &completed);
        assert_eq!(
            catalog
                .iter()
                .map(|row| row.name.as_str())
                .collect::<Vec<_>>(),
            ["Newest", "Duplicate", "Older"]
        );
    }
}
