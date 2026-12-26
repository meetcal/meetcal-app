use std::collections::HashMap;

use meetcal_wire::answers::LiftingResult;
use meetcal_wire::names::fold;

#[derive(PartialEq, Eq, Hash)]
enum Performance<'a> {
    Group(usize),
    Legacy(Option<&'a str>, String, &'a str, Option<String>, [u64; 10]),
}

const UNDATED_RESULT_DATE: &str = "1970-01-01";

fn key(row: &LiftingResult) -> Performance<'_> {
    if let Some(id) = row.performance_id {
        return Performance::Group(id);
    }
    let lifts = [
        row.body_weight,
        row.snatch1,
        row.snatch2,
        row.snatch3,
        row.snatch_best,
        row.cj1,
        row.cj2,
        row.cj3,
        row.cj_best,
        row.total,
    ]
    .map(f64::to_bits);
    let undated_meet =
        (row.date.is_empty() || row.date == UNDATED_RESULT_DATE).then(|| fold(&row.meet));
    Performance::Legacy(
        row.lifter_id.as_deref(),
        fold(&row.name),
        &row.date,
        undated_meet,
        lifts,
    )
}

pub(crate) fn performances<'a>(
    rows: impl IntoIterator<Item = &'a LiftingResult>,
) -> Vec<Vec<&'a LiftingResult>> {
    let mut positions: HashMap<_, usize> = HashMap::new();
    let mut groups: Vec<Vec<&LiftingResult>> = Vec::new();
    for row in rows {
        let performance = key(row);
        if let Some(&index) = positions.get(&performance)
            && let Some(group) = groups.get_mut(index)
        {
            group.push(row);
        } else {
            positions.insert(performance, groups.len());
            groups.push(vec![row]);
        }
    }
    groups
}

pub(crate) fn one_row_per_performance<'a>(
    rows: impl IntoIterator<Item = &'a LiftingResult>,
) -> Vec<&'a LiftingResult> {
    performances(rows)
        .into_iter()
        .filter_map(|group| group.into_iter().next())
        .collect()
}

#[cfg(test)]
#[derive(serde::Deserialize)]
pub(crate) struct Examples {
    pub(crate) divisions: Vec<LiftingResult>,
    undated: Vec<LiftingResult>,
}

#[cfg(test)]
pub(crate) fn sample() -> Examples {
    serde_json::from_str(include_str!("../../../fixtures/performances.json")).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undated_lifts_require_the_same_meet_to_share_a_performance() {
        let mut rows = sample().undated;
        rows.push(rows[0].clone());
        assert_eq!(one_row_per_performance(&rows).len(), 2);
        for row in &mut rows {
            row.date.clear();
        }
        assert_eq!(one_row_per_performance(&rows).len(), 2);
    }

    #[test]
    fn a_legacy_answer_keeps_separate_lifters_and_different_totals() {
        let first = sample().divisions.remove(0);
        let mut other = first.clone();
        other.lifter_id = Some("b".to_owned());
        let mut changed = first.clone();
        changed.total = 0.0;
        let rows = [first.clone(), first, other, changed];
        assert_eq!(one_row_per_performance(&rows).len(), 3);
    }
}
