use super::address::{HistoryEntry, query_param, use_page_address};
use super::filter_row::{Filter, FilterRow, known_choices};
use super::filters::SortOrder;
use super::ui::{RowsTable, SortSelect};
use crate::routes::catalog::DataPageLink;
use leptos::prelude::*;

pub(crate) fn order_shown<S: SortOrder>(
    rows: &[S::Row],
    filters: &[Filter<S::Row>],
    chosen: &[String],
    order: S,
) -> Vec<usize> {
    let mut shown = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| {
            filters
                .iter()
                .zip(chosen)
                .all(|(filter, choice)| filter.passes(row, choice))
        })
        .collect::<Vec<_>>();
    shown.sort_by(|(_, left), (_, right)| order.compare(left, right));
    shown.into_iter().map(|(index, _)| index).collect()
}

pub(crate) const SORT_PARAM: &str = "sort";

fn sort_or<S: SortOrder>(value: &str, default_sort: S) -> S {
    S::parse(value).unwrap_or(default_sort)
}

fn sort_value<S: SortOrder>(order: S, default_sort: S) -> &'static str {
    if order == default_sort {
        ""
    } else {
        order.value()
    }
}

pub(crate) fn filters_cleared<'a, R>(filters: &[Filter<R>]) -> Vec<(&'a str, &'a str)> {
    filters.iter().map(|filter| (filter.param(), "")).collect()
}

#[component]
pub(crate) fn ReferenceTable<S: SortOrder>(
    rows: Vec<S::Row>,
    filters: &'static [Filter<S::Row>],
    headers: &'static [&'static str],
    row: fn(&S::Row) -> AnyView,
    page: DataPageLink,
    default_sort: S,
    empty_message: &'static str,
    #[prop(optional)] below_another_filter_row: bool,
) -> impl IntoView {
    let page = use_page_address(page);
    let options = filters
        .iter()
        .map(|filter| filter.options(&rows))
        .collect::<Vec<_>>();
    let offered = filters
        .iter()
        .zip(&options)
        .map(|(filter, options)| filter.offering(options.clone()))
        .collect::<Vec<_>>();
    let in_address = filters
        .iter()
        .map(|filter| query_param(filter.param()))
        .collect::<Vec<_>>();
    let chosen = Memo::new(move |_| {
        let in_address = in_address
            .iter()
            .map(|choice| choice.get())
            .collect::<Vec<_>>();
        known_choices(&options, &in_address)
    });
    let sort_in_address = query_param(SORT_PARAM);
    let sort = Memo::new(move |_| sort_in_address.with(|value| sort_or(value, default_sort)));
    let rows = StoredValue::new(rows);
    let shown = Memo::new(move |_| {
        let order = sort.get();
        chosen.with(|chosen| rows.with_value(|rows| order_shown(rows, filters, chosen, order)))
    });

    view! {
        <FilterRow filters=offered chosen page below_another=below_another_filter_row>
            <SortSelect<S>
                sort=sort
                on_sort=move |order: S| page.change(&[(SORT_PARAM, sort_value(order, default_sort))], HistoryEntry::Push)
            />
        </FilterRow>
        <RowsTable headers rows order=shown row empty_message />
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::filters::sort_orders;
    use crate::shared::format::WeightClass;

    struct Lift {
        gender: &'static str,
        class: WeightClass,
        total: f64,
    }

    const FILTERS: &[Filter<Lift>] = &[
        Filter::gender(|lift| lift.gender),
        Filter::weight_class(|lift| &lift.class),
    ];

    sort_orders!(LiftSort for Lift {
        TotalDesc => ("total_desc", "Total: high to low", Descending by total),
        TotalAsc => ("total_asc", "Total: low to high", Ascending by total),
    });

    #[test]
    fn the_default_sort_stays_out_of_the_address_and_an_unknown_one_reads_as_the_default() {
        assert_eq!(sort_value(LiftSort::TotalDesc, LiftSort::TotalDesc), "");
        assert_eq!(
            sort_value(LiftSort::TotalAsc, LiftSort::TotalDesc),
            "total_asc"
        );
        assert_eq!(
            sort_or("total_asc", LiftSort::TotalDesc),
            LiftSort::TotalAsc
        );
        assert_eq!(sort_or("", LiftSort::TotalDesc), LiftSort::TotalDesc);
        assert_eq!(
            sort_or("rank_asc", LiftSort::TotalDesc),
            LiftSort::TotalDesc
        );
    }

    #[test]
    fn a_new_page_level_choice_clears_every_filter_of_the_table() {
        assert_eq!(
            filters_cleared(FILTERS),
            vec![("gender", ""), ("class", "")]
        );
    }

    fn lifts() -> Vec<Lift> {
        [
            ("Women", "110+kg", 200.0),
            ("Men", "65kg", 250.0),
            ("Women", "69kg", 180.0),
            ("Men", "110kg", 320.0),
        ]
        .into_iter()
        .map(|(gender, class, total)| Lift {
            gender,
            class: WeightClass::from(class.to_owned()),
            total,
        })
        .collect()
    }

    #[test]
    fn the_order_shown_names_each_row_that_passes_every_filter_by_its_place_in_the_answer() {
        let rows = lifts();
        let shown = |gender: &str, class: &str, order: LiftSort| {
            order_shown(
                &rows,
                FILTERS,
                &[gender.to_owned(), class.to_owned()],
                order,
            )
        };
        assert_eq!(shown("Women", "", LiftSort::TotalAsc), [2, 0]);
        assert_eq!(shown("", "", LiftSort::TotalDesc), [3, 1, 0, 2]);
        assert_eq!(shown("Women", "69kg", LiftSort::TotalDesc), [2]);
        assert!(shown("Men", "69kg", LiftSort::TotalDesc).is_empty());
    }
}
