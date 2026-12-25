use crate::routes::catalog;
use crate::shared::{
    address::{HistoryEntry, chosen, query_param, use_page_address},
    filters::{compare_weight_classes, sort_orders},
    format::{display_weight_class, reference_value},
    loading::{Load, load_query, select_response, table_response},
    models::RecordHolder,
    reference_table::{Filter, OptionOrder, ReferenceTable, TableSort, filters_cleared},
    ui::{DataPage, FilterSelect, RecordLift},
};
use crate::utils::api::{queries, query_with, sent_or_null};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize)]
struct WsoRecordsQuery {
    wso: String,
}

#[derive(Clone, Debug, Deserialize)]
struct WsoRecord {
    age_category: String,
    #[serde(deserialize_with = "sent_or_null")]
    cj_record: Option<f64>,
    gender: String,
    #[serde(deserialize_with = "sent_or_null")]
    snatch_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    total_record: Option<f64>,
    weight_class: String,
    #[serde(deserialize_with = "sent_or_null")]
    snatch_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    cj_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    total_by: Option<RecordHolder>,
}

impl WsoRecord {
    fn shown(self) -> Self {
        Self {
            weight_class: display_weight_class(&self.weight_class),
            ..self
        }
    }
}

fn gender(record: &WsoRecord) -> &str {
    &record.gender
}

fn age(record: &WsoRecord) -> &str {
    &record.age_category
}

fn weight_class(record: &WsoRecord) -> &str {
    &record.weight_class
}

const FILTERS: &[Filter<WsoRecord>] = &[
    Filter {
        label: "Gender",
        param: "gender",
        placeholder: "All genders",
        value: gender,
        order: OptionOrder::Alphabetical,
    },
    Filter {
        label: "Age",
        param: "age",
        placeholder: "All ages",
        value: age,
        order: OptionOrder::Alphabetical,
    },
    Filter {
        label: "Weight class",
        param: "class",
        placeholder: "All classes",
        value: weight_class,
        order: OptionOrder::ByWeight,
    },
];

const HEADERS: &[&str] = &[
    "Gender",
    "Age",
    "Weight class",
    "Snatch",
    "Clean & jerk",
    "Total",
];

sort_orders!(WsoRecordSort {
    TotalDesc => ("total_desc", "Total: high to low"),
    SnatchDesc => ("snatch_desc", "Snatch: high to low"),
    CjDesc => ("cj_desc", "Clean & jerk: high to low"),
    WeightAsc => ("weight_asc", "Weight class"),
});

impl TableSort<WsoRecord> for WsoRecordSort {
    fn sort(self, rows: &mut [&WsoRecord]) {
        match self {
            WsoRecordSort::SnatchDesc => rows.sort_by(|left, right| {
                right
                    .snatch_record
                    .unwrap_or_default()
                    .total_cmp(&left.snatch_record.unwrap_or_default())
            }),
            WsoRecordSort::CjDesc => rows.sort_by(|left, right| {
                right
                    .cj_record
                    .unwrap_or_default()
                    .total_cmp(&left.cj_record.unwrap_or_default())
            }),
            WsoRecordSort::WeightAsc => rows.sort_by(|left, right| {
                compare_weight_classes(&left.weight_class, &right.weight_class)
            }),
            WsoRecordSort::TotalDesc => rows.sort_by(|left, right| {
                right
                    .total_record
                    .unwrap_or_default()
                    .total_cmp(&left.total_record.unwrap_or_default())
            }),
        }
    }
}

fn record_row(record: &WsoRecord) -> AnyView {
    view! {
        <tr>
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

const PATH: &str = "/wso-records";

#[component]
pub fn WsoRecords() -> impl IntoView {
    let page = use_page_address(PATH);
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
            .map(|records| records.into_iter().map(WsoRecord::shown).collect())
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
                        <ReferenceTable rows=records.to_vec() filters=FILTERS headers=HEADERS row=record_row path=PATH default_sort=WsoRecordSort::TotalDesc empty_message="No WSO records match these filters." below_another_filter_row=true />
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
            .map(|row| (row.snatch_record, row.cj_record, row.total_by.is_some()))
            .collect();
        assert_eq!(
            lifts,
            [(Some(95.0), Some(118.0), true), (Some(100.0), None, false)]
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

    #[test]
    fn every_sort_order_in_the_menu_is_one_the_table_sorts_by() {
        crate::shared::filters::assert_each_sort_order_parses_to_itself::<WsoRecordSort>();
    }
}
