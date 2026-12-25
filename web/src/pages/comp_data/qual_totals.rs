use crate::routes::catalog;
use crate::shared::{
    address::use_page_address,
    filter_row::Filter,
    filters::sort_orders,
    format::WeightClass,
    loading::{Load, load_query, table_response},
    narrowed::{Category, Narrowing, narrowed_choices, narrowing_row},
    reference_table::ReferenceTable,
    ui::DataPage,
};
use crate::utils::api::{queries, query_with};
use leptos::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
struct QualifyingTotal {
    qualifying_total: f64,
    event_name: String,
    gender: String,
    age_category: String,
    weight_class: WeightClass,
}

const FILTERS: &[Filter<QualifyingTotal>] = &[Filter::weight_class(|row| &row.weight_class)];

const NARROWING: Narrowing = Narrowing::by("Event", "event", "All Events", "event");

const HEADERS: &[&str; catalog::QUALIFYING_TOTALS_COLUMNS] =
    &["Event", "Gender", "Age", "Weight Class", "Total"];

sort_orders!(QualifyingTotalSort for QualifyingTotal {
    TotalAsc => ("total_asc", "Total (Low to High)", Ascending by qualifying_total),
    TotalDesc => ("total_desc", "Total (High to Low)", Descending by qualifying_total),
    EventAsc => ("event_asc", "Event (A to Z)", Ascending by event_name),
    EventDesc => ("event_desc", "Event (Z to A)", Descending by event_name),
});

fn total_row(total: &QualifyingTotal) -> AnyView {
    view! {
        <tr>
            <td>{total.event_name.clone()}</td>
            <td>{total.gender.clone()}</td>
            <td>{total.age_category.clone()}</td>
            <td>{total.weight_class.to_string()}</td>
            <td>{total.qualifying_total}</td>
        </tr>
    }
    .into_any()
}

#[component]
pub fn QualifyingTotals() -> impl IntoView {
    let page = use_page_address(catalog::QUALIFYING_TOTALS);
    let categories = load_query::<Vec<Category>>(queries::QUALIFYING_TOTAL_CATEGORIES);
    let chosen = narrowed_choices(NARROWING, categories);
    let totals = Load::new(
        move || Some(chosen.get()),
        |chosen| async move {
            query_with::<Vec<QualifyingTotal>, _>(
                queries::QUALIFYING_TOTALS,
                &NARROWING.arguments(&chosen),
            )
            .await
        },
    );

    view! {
        <DataPage page=catalog::QUALIFYING_TOTALS>
            {move || narrowing_row(NARROWING, categories, chosen, page, "events")}
            {move || table_response(totals, None, HEADERS.len(), "qualifying totals", |totals| {
                view! {
                    <ReferenceTable rows=totals.to_vec() filters=FILTERS headers=HEADERS row=total_row page=catalog::QUALIFYING_TOTALS default_sort=QualifyingTotalSort::TotalAsc empty_message="No qualifying totals match these filters." below_another_filter_row=true />
                }
                .into_any()
            })}
        </DataPage>
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{queries, wire, wire_fixture};

    #[test]
    fn qualifying_totals_read_the_servers_answer() {
        let answers: Vec<Vec<QualifyingTotal>> = wire::read(
            queries::QUALIFYING_TOTALS,
            wire_fixture!("reference.qualifyingTotals"),
        );
        let totals: Vec<_> = answers
            .iter()
            .flatten()
            .map(|row| row.qualifying_total)
            .collect();
        assert_eq!(totals, [170.0, 260.0]);
    }
}
