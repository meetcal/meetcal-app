use crate::routes::catalog;
use crate::shared::{
    address::use_page_address,
    filter_row::Filter,
    filters::sort_orders,
    format::WeightClass,
    loading::{Load, load_query, table_response},
    models::RecordLifts,
    narrowed::{Category, Narrowing, narrowed_choices, narrowing_row},
    reference_table::ReferenceTable,
    ui::{DataPage, RecordLiftCells},
};
use crate::utils::api::{queries, query_with};
use leptos::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
struct Record {
    age_category: String,
    gender: String,
    weight_class: WeightClass,
    record_type: String,
    #[serde(flatten)]
    lifts: RecordLifts,
}

const FILTERS: &[Filter<Record>] = &[Filter::weight_class(|row| &row.weight_class)];

const NARROWING: Narrowing = Narrowing::by(
    "Organization",
    "organization",
    "All Organizations",
    "federation",
);

const HEADERS: &[&str; catalog::RECORDS_COLUMNS] = &[
    "Type",
    "Gender",
    "Age",
    "Weight Class",
    "Snatch",
    "Clean & Jerk",
    "Total",
];

sort_orders!(RecordSort for Record {
    TotalDesc => ("total_desc", "Total (High to Low)", Descending by lifts.total_record),
    TotalAsc => ("total_asc", "Total (Low to High)", Ascending by lifts.total_record),
    SnatchDesc => ("snatch_desc", "Snatch (High to Low)", Descending by lifts.snatch_record),
    SnatchAsc => ("snatch_asc", "Snatch (Low to High)", Ascending by lifts.snatch_record),
    CjDesc => ("cj_desc", "Clean & Jerk (High to Low)", Descending by lifts.cj_record),
    CjAsc => ("cj_asc", "Clean & Jerk (Low to High)", Ascending by lifts.cj_record),
});

fn record_row(record: &Record) -> AnyView {
    view! {
        <tr>
            <td>{record.record_type.clone()}</td>
            <td>{record.gender.clone()}</td>
            <td>{record.age_category.clone()}</td>
            <td>{record.weight_class.to_string()}</td>
            <RecordLiftCells lifts=record.lifts.clone() />
        </tr>
    }
    .into_any()
}

#[component]
pub fn Records() -> impl IntoView {
    let page = use_page_address(catalog::RECORDS);
    let categories = load_query::<Vec<Category>>(queries::RECORD_CATEGORIES);
    let chosen = narrowed_choices(NARROWING, categories);
    let records = Load::new(
        move || Some(chosen.get()),
        |chosen| async move {
            query_with::<Vec<Record>, _>(queries::RECORDS, &NARROWING.arguments(&chosen)).await
        },
    );

    view! {
        <DataPage page=catalog::RECORDS>
            {move || narrowing_row(NARROWING, categories, chosen, page, "record lists")}
            {move || table_response(records, None, HEADERS.len(), "records", |records| {
                view! {
                    <ReferenceTable rows=records.to_vec() filters=FILTERS headers=HEADERS row=record_row page=catalog::RECORDS default_sort=RecordSort::TotalDesc empty_message="No records match these filters." below_another_filter_row=true />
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
    fn records_read_the_servers_answer() {
        let answers: Vec<Vec<Record>> =
            wire::read(queries::RECORDS, wire_fixture!("reference.records"));
        let holders: Vec<_> = answers
            .iter()
            .flatten()
            .map(|record| (record.lifts.snatch_by.is_some(), record.lifts.total_record))
            .collect();
        assert_eq!(
            holders,
            [
                (true, Some(250.0)),
                (false, Some(260.0)),
                (false, Some(353.0)),
                (false, Some(366.0))
            ]
        );
    }
}
