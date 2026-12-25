use crate::routes::catalog;
use crate::shared::{
    filter_row::Filter,
    filters::sort_orders,
    format::WeightClass,
    loading::{load_query, table_response},
    reference_table::ReferenceTable,
    ui::DataPage,
};
use crate::utils::api::queries;
use leptos::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
struct Ranking {
    meet: String,
    ranking: f64,
    name: String,
    weight_class: WeightClass,
    total: f64,
    percent_a: f64,
    gender: String,
    age_category: String,
}

const FILTERS: &[Filter<Ranking>] = &[
    Filter::text("Meet", "meet", "All Meets", |row| &row.meet),
    Filter::gender(|row| &row.gender),
    Filter::age(|row| &row.age_category),
    Filter::weight_class(|row| &row.weight_class),
];

const HEADERS: &[&str; catalog::RANKINGS_COLUMNS] = &[
    "Rank",
    "Athlete",
    "Meet",
    "Gender",
    "Age",
    "Weight Class",
    "Total",
    "Percent A",
];

sort_orders!(RankingSort for Ranking {
    RankAsc => ("rank_asc", "Rank (Low to High)", Ascending by ranking),
    RankDesc => ("rank_desc", "Rank (High to Low)", Descending by ranking),
    PercentADesc => ("percent_a_desc", "Percent A (High to Low)", Descending by percent_a),
    PercentAAsc => ("percent_a_asc", "Percent A (Low to High)", Ascending by percent_a),
    TotalDesc => ("total_desc", "Total (High to Low)", Descending by total),
    TotalAsc => ("total_asc", "Total (Low to High)", Ascending by total),
});

fn ranking_row(ranking: &Ranking) -> AnyView {
    view! {
        <tr>
            <td>{ranking.ranking}</td>
            <td>{ranking.name.clone()}</td>
            <td>{ranking.meet.clone()}</td>
            <td>{ranking.gender.clone()}</td>
            <td>{ranking.age_category.clone()}</td>
            <td>{ranking.weight_class.to_string()}</td>
            <td>{ranking.total}</td>
            <td>{ranking.percent_a}</td>
        </tr>
    }
    .into_any()
}

#[component]
pub fn Rankings() -> impl IntoView {
    let rankings = load_query::<Vec<Ranking>>(queries::INTL_RANKINGS);

    view! {
        <DataPage
            page=catalog::RANKINGS
        >
            {move || table_response(rankings, None, HEADERS.len(), "rankings", |rankings| {
                view! {
                    <ReferenceTable rows=rankings.to_vec() filters=FILTERS headers=HEADERS row=ranking_row page=catalog::RANKINGS default_sort=RankingSort::RankAsc empty_message="No rankings match these filters." />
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
    fn rankings_read_the_servers_answer() {
        let answers: Vec<Vec<Ranking>> = wire::read(
            queries::INTL_RANKINGS,
            wire_fixture!("reference.intlRankings"),
        );
        let percent: Vec<_> = answers.iter().flatten().map(|row| row.percent_a).collect();
        assert_eq!(percent, [104.5]);
    }
}
