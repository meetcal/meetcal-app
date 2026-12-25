use super::address::{PageAddress, query_param};
use super::filter_row::{Filter, FilterRow, known_choices};
use super::loading::{Load, LoadState, load_error};
use leptos::prelude::*;
use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Category {
    #[serde(alias = "record_type", alias = "event_name")]
    pub kind: String,
    pub gender: String,
    pub age_category: String,
}

#[derive(Clone, Copy)]
pub(crate) struct Narrowing {
    kind: Filter<Category>,
    kind_argument: &'static str,
}

impl Narrowing {
    pub(crate) const fn by(
        label: &'static str,
        param: &'static str,
        placeholder: &'static str,
        argument: &'static str,
    ) -> Self {
        Self {
            kind: Filter::text(label, param, placeholder, |category| &category.kind),
            kind_argument: argument,
        }
    }

    fn filters_and_arguments(self) -> [(Filter<Category>, &'static str); 3] {
        [
            (self.kind, self.kind_argument),
            (Filter::gender(|category| &category.gender), "gender"),
            (
                Filter::age(|category| &category.age_category),
                "ageCategory",
            ),
        ]
    }

    fn filters(self) -> [Filter<Category>; 3] {
        self.filters_and_arguments().map(|(filter, _)| filter)
    }

    fn options(self, categories: &[Category]) -> Vec<Vec<String>> {
        self.filters()
            .map(|filter| filter.options(categories))
            .to_vec()
    }

    pub(crate) fn arguments(self, choices: &[String]) -> Value {
        self.filters_and_arguments()
            .into_iter()
            .zip(choices)
            .filter(|(_, choice)| !choice.is_empty())
            .map(|((_, argument), choice)| (argument.to_owned(), Value::from(choice.as_str())))
            .collect::<Map<_, _>>()
            .into()
    }
}

pub(crate) fn narrowed_choices(
    narrowing: Narrowing,
    categories: Load<(), Vec<Category>>,
) -> Memo<Vec<String>> {
    let in_address = narrowing
        .filters()
        .map(|filter| query_param(filter.param()));
    Memo::new(move |_| {
        let in_address = in_address.map(|choice| choice.get());
        categories.with(|state| match state {
            LoadState::Ready(categories) => {
                known_choices(&narrowing.options(categories), &in_address)
            }
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => in_address.to_vec(),
        })
    })
}

pub(crate) fn narrowing_row(
    narrowing: Narrowing,
    categories: Load<(), Vec<Category>>,
    chosen: Memo<Vec<String>>,
    page: PageAddress,
    label: &'static str,
) -> AnyView {
    let row = |categories: &[Category]| {
        let filters = narrowing
            .filters()
            .into_iter()
            .zip(narrowing.options(categories))
            .map(|(filter, options)| filter.offering(options))
            .collect::<Vec<_>>();
        view! { <FilterRow filters chosen page /> }.into_any()
    };
    categories.with(|state| match state {
        LoadState::Ready(categories) => row(categories),
        LoadState::Idle | LoadState::Loading => row(&[]),
        LoadState::Failed(error) => load_error(label, error, move || categories.retry()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{queries, wire, wire_fixture};

    const RECORDS: Narrowing = Narrowing::by(
        "Organization",
        "organization",
        "All organizations",
        "federation",
    );

    fn category(kind: &str, gender: &str, age: &str) -> Category {
        Category {
            kind: kind.to_owned(),
            gender: gender.to_owned(),
            age_category: age.to_owned(),
        }
    }

    #[test]
    fn both_tables_read_the_servers_categories() {
        let records: Vec<Vec<Category>> = wire::read(
            queries::RECORD_CATEGORIES,
            wire_fixture!("reference.recordCategories"),
        );
        let totals: Vec<Vec<Category>> = wire::read(
            queries::QUALIFYING_TOTAL_CATEGORIES,
            wire_fixture!("reference.qualifyingTotalCategories"),
        );
        assert_eq!(
            records,
            [vec![
                category("USAW", "Men", "Senior"),
                category("USAW", "Women", "Senior"),
            ]]
        );
        assert_eq!(
            totals,
            [vec![
                category("National Championships", "Men", "Senior"),
                category("National Championships", "Women", "Senior"),
            ]]
        );
    }

    #[test]
    fn the_options_are_the_listed_categories_values_once_each() {
        let options = RECORDS.options(&[
            category("USAW", "Women", "Senior"),
            category("IWF", "Men", "Junior"),
            category("USAW", "Men", "Senior"),
        ]);
        assert_eq!(options[0], ["IWF", "USAW"]);
        assert_eq!(options[1], ["Men", "Women"]);
        assert_eq!(options[2], ["Junior", "Senior"]);
    }

    #[test]
    fn only_the_chosen_filters_are_sent_under_the_servers_names() {
        let choices = ["USAW".to_owned(), String::new(), "Senior".to_owned()];
        assert_eq!(
            RECORDS.arguments(&choices),
            serde_json::json!({"federation": "USAW", "ageCategory": "Senior"})
        );
        assert_eq!(
            RECORDS.arguments(&[String::new(), String::new(), String::new()]),
            serde_json::json!({})
        );
    }
}
