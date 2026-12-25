use crate::routes::catalog;
use crate::shared::{
    address::{HistoryEntry, chosen, query_param, use_page_address},
    filter_row::Filter,
    filters::sort_orders,
    format::WeightClass,
    loading::{Load, load_query, select_response, table_response},
    models::RecordLifts,
    reference_table::{ReferenceTable, filters_cleared},
    ui::{DataPage, FilterSelect, RecordLiftCells},
};
use crate::utils::api::{queries, query_with};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize)]
struct WsoRecordsQuery {
    wso: String,
}

#[derive(Clone, Debug, Deserialize)]
struct WsoRecord {
    age_category: String,
    gender: String,
    weight_class: WeightClass,
    #[serde(flatten)]
    lifts: RecordLifts,
}

const FILTERS: &[Filter<WsoRecord>] = &[
    Filter::gender(|row| &row.gender),
    Filter::age(|row| &row.age_category),
    Filter::weight_class(|row| &row.weight_class),
];

const HEADERS: &[&str] = &[
    "Gender",
    "Age",
    "Weight Class",
    "Snatch",
    "Clean & Jerk",
    "Total",
];

sort_orders!(WsoRecordSort for WsoRecord {
    TotalDesc => ("total_desc", "Total (High to Low)", Descending by lifts.total_record),
    SnatchDesc => ("snatch_desc", "Snatch (High to Low)", Descending by lifts.snatch_record),
    CjDesc => ("cj_desc", "Clean & Jerk (High to Low)", Descending by lifts.cj_record),
    WeightAsc => ("weight_asc", "Weight Class", Ascending by weight_class),
});

fn record_row(record: &WsoRecord) -> AnyView {
    view! {
        <tr>
            <td>{record.gender.clone()}</td>
            <td>{record.age_category.clone()}</td>
            <td>{record.weight_class.to_string()}</td>
            <RecordLiftCells lifts=record.lifts.clone() />
        </tr>
    }
    .into_any()
}

#[component]
pub fn WsoRecords() -> impl IntoView {
    let page = use_page_address(catalog::WSO_RECORDS);
    let wso = query_param("wso");

    let organizations = load_query::<Vec<String>>(queries::WSO_LIST);
    let records = Load::new(
        move || chosen(wso.get()),
        |selected_wso| async move {
            query_with::<Vec<WsoRecord>, _>(
                queries::WSO_RECORDS,
                &WsoRecordsQuery { wso: selected_wso },
            )
            .await
        },
    );

    view! {
        <DataPage
            page=catalog::WSO_RECORDS
        >
            {move || select_response(organizations, None, "Loading organizations…", "WSOs", |organizations| view! {
                <div class="data-filters">
                    <FilterSelect
                        label="Organization"
                        placeholder="Choose a WSO"
                        values=organizations.to_vec()
                        selected=wso
                        on_select=move |value: String| {
                            let mut changes = filters_cleared(FILTERS);
                            changes.push(("wso", value.as_str()));
                            page.change(&changes, HistoryEntry::Push);
                        }
                    />
                </div>
            }.into_any())}

            {move || {
                table_response(records, Some("Choose an organization to view its records."), HEADERS.len(), "WSO records", |records| {
                    view! {
                        <ReferenceTable rows=records.to_vec() filters=FILTERS headers=HEADERS row=record_row page=catalog::WSO_RECORDS default_sort=WsoRecordSort::TotalDesc empty_message="No WSO records match these filters." below_another_filter_row=true />
                    }
                    .into_any()
                })
            }}
        </DataPage>
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{queries, wire, wire_fixture};

    #[test]
    fn wso_records_read_the_servers_answer() {
        let answers: Vec<Vec<WsoRecord>> =
            wire::read(queries::WSO_RECORDS, wire_fixture!("reference.wsoRecords"));
        let lifts: Vec<_> = answers
            .iter()
            .flatten()
            .map(|row| {
                (
                    row.lifts.snatch_record,
                    row.lifts.cj_record,
                    row.lifts.total_by.is_some(),
                )
            })
            .collect();
        assert_eq!(
            lifts,
            [
                (Some(95.0), Some(118.0), true),
                (Some(100.0), None, false),
                (Some(126.0), Some(155.0), false),
                (Some(130.0), Some(160.0), false)
            ]
        );
    }

    #[test]
    fn wso_query_names_the_organization() {
        let query = serde_json::to_value(WsoRecordsQuery {
            wso: "Carolina WSO".to_owned(),
        })
        .unwrap();

        assert_eq!(query, serde_json::json!({"wso": "Carolina WSO"}));
    }
}
