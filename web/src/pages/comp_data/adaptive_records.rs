use crate::routes::catalog;
use crate::shared::{
    address::{HistoryEntry, query_param, use_page_address},
    filter_row::Filter,
    filters::sort_orders,
    format::{GENDERS, WeightClass, reference_value},
    loading::{Load, table_response},
    reference_table::{ReferenceTable, filters_cleared},
    ui::{ChoiceSelect, DataPage, SelectOptions},
};
use crate::utils::api::{queries, query_with};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize)]
struct AdaptiveQuery {
    gender: String,
}

#[derive(Clone, Debug, Deserialize)]
struct AdaptiveRecord {
    weight_class: WeightClass,
    snatch: f64,
    cj: f64,
    total: f64,
}

const FILTERS: &[Filter<AdaptiveRecord>] = &[Filter::weight_class(|row| &row.weight_class)];

const HEADERS: &[&str; catalog::ADAPTIVE_RECORDS_COLUMNS] =
    &["Weight Class", "Snatch", "Clean & Jerk", "Total"];

sort_orders!(AdaptiveRecordSort for AdaptiveRecord {
    WeightAsc => ("weight_asc", "Weight Class", Ascending by weight_class),
    TotalDesc => ("total_desc", "Total (High to Low)", Descending by total),
    SnatchDesc => ("snatch_desc", "Snatch (High to Low)", Descending by snatch),
    CjDesc => ("cj_desc", "Clean & Jerk (High to Low)", Descending by cj),
});

fn record_row(record: &AdaptiveRecord) -> AnyView {
    view! {
        <tr>
            <td>{record.weight_class.to_string()}</td>
            <td>{reference_value(record.snatch)}</td>
            <td>{reference_value(record.cj)}</td>
            <td>{reference_value(record.total)}</td>
        </tr>
    }
    .into_any()
}

const DEFAULT_GENDER: &str = "Men";

fn shown_gender(chosen: &str) -> &'static str {
    GENDERS
        .into_iter()
        .find(|gender| *gender == chosen)
        .unwrap_or(DEFAULT_GENDER)
}

#[component]
pub fn AdaptiveRecords() -> impl IntoView {
    let page = use_page_address(catalog::ADAPTIVE_RECORDS);
    let gender_in_address = query_param("gender");
    let gender = Memo::new(move |_| {
        gender_in_address
            .with(|chosen| shown_gender(chosen))
            .to_owned()
    });
    let records = Load::new(
        move || Some(gender.get()),
        |gender| async move {
            query_with::<Vec<AdaptiveRecord>, _>(
                queries::ADAPTIVE_RECORDS,
                &AdaptiveQuery { gender },
            )
            .await
        },
    );

    view! {
        <DataPage
            page=catalog::ADAPTIVE_RECORDS
        >
            <div class="data-filters">
                <ChoiceSelect
                    label="Gender"
                    selected=gender
                    on_choose=move |gender: String| {
                        let mut changes = filters_cleared(FILTERS);
                        changes.push(("gender", if gender == DEFAULT_GENDER { "" } else { gender.as_str() }));
                        page.change(&changes, HistoryEntry::Push);
                    }
                >
                    <SelectOptions values=GENDERS.map(str::to_owned).to_vec() selected=gender.get_untracked() />
                </ChoiceSelect>
            </div>
            {move || table_response(records, None, HEADERS.len(), "adaptive records", |records| {
                view! {
                    <ReferenceTable rows=records.to_vec() filters=FILTERS headers=HEADERS row=record_row page=catalog::ADAPTIVE_RECORDS default_sort=AdaptiveRecordSort::WeightAsc empty_message="No adaptive records match these filters." below_another_filter_row=true />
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
    fn adaptive_records_read_the_servers_answer() {
        let answers: Vec<Vec<AdaptiveRecord>> = wire::read(
            queries::ADAPTIVE_RECORDS,
            wire_fixture!("reference.adaptiveRecords"),
        );
        let totals: Vec<_> = answers.iter().flatten().map(|row| row.total).collect();
        assert_eq!(totals, [200.0]);
    }

    #[test]
    fn the_address_gender_is_shown_only_when_the_page_offers_it() {
        assert_eq!(shown_gender("Women"), "Women");
        assert_eq!(shown_gender("Men"), "Men");
        assert_eq!(shown_gender(""), DEFAULT_GENDER);
        assert_eq!(shown_gender("women"), DEFAULT_GENDER);
    }

    #[test]
    fn adaptive_query_matches_the_backend_contract() {
        let query = serde_json::to_value(AdaptiveQuery {
            gender: "Women".to_owned(),
        })
        .unwrap();

        assert_eq!(query, serde_json::json!({"gender": "Women"}));
    }
}
