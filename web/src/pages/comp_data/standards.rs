use crate::routes::catalog;
use crate::shared::{
    filter_row::Filter,
    filters::sort_orders,
    format::recorded_or_dash,
    loading::{load_query, table_response},
    reference_table::ReferenceTable,
    ui::DataPage,
};
use crate::utils::api::queries;
use leptos::prelude::*;
use meetcal_wire::answers::Standard;

const FILTERS: &[Filter<Standard>] = &[
    Filter::gender(|row| &row.gender),
    Filter::age(|row| &row.age_category),
    Filter::weight_class(|row| &row.weight_class),
];

const HEADERS: &[&str; catalog::STANDARDS_COLUMNS] = &["Gender", "Age", "Weight Class", "A", "B"];

sort_orders!(StandardSort for Standard {
    ADesc => ("standard_a_desc", "A (High to Low)", Descending by standard_a),
    AAsc => ("standard_a_asc", "A (Low to High)", Ascending by standard_a),
    BDesc => ("standard_b_desc", "B (High to Low)", Descending by standard_b),
    BAsc => ("standard_b_asc", "B (Low to High)", Ascending by standard_b),
});

fn standard_row(standard: &Standard) -> AnyView {
    view! {
        <tr>
            <td>{standard.gender.clone()}</td>
            <td>{standard.age_category.clone()}</td>
            <td>{standard.weight_class.to_string()}</td>
            <td>{recorded_or_dash(standard.standard_a)}</td>
            <td>{recorded_or_dash(standard.standard_b)}</td>
        </tr>
    }
    .into_any()
}

#[component]
pub fn Standards() -> impl IntoView {
    let standards = load_query(queries::STANDARDS);

    view! {
        <DataPage
            page=catalog::STANDARDS
        >
            {move || table_response(standards, None, HEADERS.len(), "standards", |standards| {
                view! {
                    <ReferenceTable rows=standards.to_vec() filters=FILTERS headers=HEADERS row=standard_row page=catalog::STANDARDS default_sort=StandardSort::ADesc empty_message="No standards match these filters." />
                }
                .into_any()
            })}
        </DataPage>
    }
}
