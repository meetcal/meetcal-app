use crate::routes::catalog;
use crate::shared::{
    address::use_page_address,
    filters::{SortDirection, sort_numeric, sort_orders},
    format::{display_weight_class, reference_value},
    loading::{Load, load_query, table_response},
    models::RecordHolder,
    narrowed::{Category, Narrowing, narrowed_choices, narrowing_row},
    reference_table::{Filter, OptionOrder, ReferenceTable, TableSort},
    ui::{DataPage, RecordLift},
};
use crate::utils::api::{queries, query_with, sent_or_null};
use leptos::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
struct Record {
    age_category: String,
    gender: String,
    weight_class: String,
    record_type: String,
    #[serde(deserialize_with = "sent_or_null")]
    snatch_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    cj_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    total_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    snatch_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    cj_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    total_by: Option<RecordHolder>,
}

impl Record {
    fn shown(self) -> Self {
        Self {
            weight_class: display_weight_class(&self.weight_class),
            ..self
        }
    }
}

const PATH: &str = "/records";

fn weight_class(record: &Record) -> &str {
    &record.weight_class
}

const FILTERS: &[Filter<Record>] = &[Filter {
    label: "Weight class",
    param: "class",
    placeholder: "All classes",
    value: weight_class,
    order: OptionOrder::ByWeight,
}];

const NARROWING: Narrowing = Narrowing {
    kind_label: "Organization",
    kind_param: "organization",
    kind_placeholder: "All organizations",
    kind_argument: "federation",
};

const HEADERS: &[&str; catalog::RECORDS_COLUMNS] = &[
    "Type",
    "Gender",
    "Age",
    "Weight class",
    "Snatch",
    "Clean & jerk",
    "Total",
];

sort_orders!(RecordSort {
    TotalDesc => ("total_desc", "Total: high to low"),
    TotalAsc => ("total_asc", "Total: low to high"),
    SnatchDesc => ("snatch_desc", "Snatch: high to low"),
    SnatchAsc => ("snatch_asc", "Snatch: low to high"),
    CjDesc => ("cj_desc", "Clean & jerk: high to low"),
    CjAsc => ("cj_asc", "Clean & jerk: low to high"),
});

impl TableSort<Record> for RecordSort {
    fn sort(self, rows: &mut [&Record]) {
        match self {
            RecordSort::SnatchDesc => sort_numeric(
                rows,
                |row| row.snatch_record.unwrap_or_default(),
                SortDirection::Descending,
            ),
            RecordSort::SnatchAsc => sort_numeric(
                rows,
                |row| row.snatch_record.unwrap_or_default(),
                SortDirection::Ascending,
            ),
            RecordSort::CjDesc => sort_numeric(
                rows,
                |row| row.cj_record.unwrap_or_default(),
                SortDirection::Descending,
            ),
            RecordSort::CjAsc => sort_numeric(
                rows,
                |row| row.cj_record.unwrap_or_default(),
                SortDirection::Ascending,
            ),
            RecordSort::TotalAsc => sort_numeric(
                rows,
                |row| row.total_record.unwrap_or_default(),
                SortDirection::Ascending,
            ),
            RecordSort::TotalDesc => sort_numeric(
                rows,
                |row| row.total_record.unwrap_or_default(),
                SortDirection::Descending,
            ),
        }
    }
}

fn record_row(record: &Record) -> AnyView {
    view! {
        <tr>
            <td>{record.record_type.clone()}</td>
            <td>{record.gender.clone()}</td>
            <td>{record.age_category.clone()}</td>
            <td>{record.weight_class.clone()}</td>
            <RecordLift value=reference_value(record.snatch_record) holder=record.snatch_by.clone() />
            <RecordLift value=reference_value(record.cj_record) holder=record.cj_by.clone() />
            <RecordLift value=reference_value(record.total_record) holder=record.total_by.clone() />
        </tr>
    }
    .into_any()
}

#[component]
pub fn Records() -> impl IntoView {
    let page = use_page_address(PATH);
    let categories = load_query::<Vec<Category>>(queries::RECORD_CATEGORIES);
    let chosen = narrowed_choices(NARROWING, categories);
    let records = Load::new(
        move || Some(chosen.get()),
        |chosen| async move {
            query_with::<Vec<Record>, _>(queries::RECORDS, &NARROWING.arguments(&chosen))
                .await
                .map(|records| records.into_iter().map(Record::shown).collect())
        },
    );

    view! {
        <DataPage page=catalog::RECORDS>
            {move || narrowing_row(NARROWING, categories, chosen, page, "record lists")}
            {move || table_response(records, None, HEADERS.len(), "records", |records| {
                view! {
                    <ReferenceTable rows=records.to_vec() filters=FILTERS headers=HEADERS row=record_row path=PATH default_sort=RecordSort::TotalDesc empty_message="No records match these filters." below_another_filter_row=true />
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
            .map(|record| (record.snatch_by.is_some(), record.total_record))
            .collect();
        assert_eq!(holders, [(true, Some(250.0)), (false, Some(260.0))]);
    }

    #[test]
    fn every_sort_order_in_the_menu_is_one_the_table_sorts_by() {
        crate::shared::filters::assert_each_sort_order_parses_to_itself::<RecordSort>();
    }
}
