use std::collections::HashMap;

use meetcal_wire::answers::LiftingResult;
use meetcal_wire::names::fold;

#[derive(PartialEq, Eq, Hash)]
enum Performance<'a> {
    Group(usize),
    Legacy(Option<&'a str>, String, &'a str, [u64; 10]),
}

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
    Performance::Legacy(row.lifter_id.as_deref(), fold(&row.name), &row.date, lifts)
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
pub(crate) fn sample() -> Vec<LiftingResult> {
    serde_json::from_str(include_str!("../../../fixtures/performances.json")).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_legacy_answer_keeps_separate_lifters_and_different_totals() {
        let first = sample().remove(0);
        let mut other = first.clone();
        other.lifter_id = Some("b".to_owned());
        let mut changed = first.clone();
        changed.total = 0.0;
        let rows = [first.clone(), first, other, changed];
        assert_eq!(one_row_per_performance(&rows).len(), 3);
    }
}
