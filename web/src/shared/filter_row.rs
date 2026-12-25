use super::address::{HistoryEntry, PageAddress};
use super::filters::{filter_options, weight_class_options};
use super::format::WeightClass;
use super::ui::FilterSelect;
use leptos::prelude::*;

enum FilterValue<R: 'static> {
    Text(fn(&R) -> &str),
    WeightClass(fn(&R) -> &WeightClass),
}

impl<R> Clone for FilterValue<R> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<R> Copy for FilterValue<R> {}

pub(crate) struct Filter<R: 'static> {
    label: &'static str,
    param: &'static str,
    placeholder: &'static str,
    value: FilterValue<R>,
}

impl<R> Clone for Filter<R> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<R> Copy for Filter<R> {}

impl<R> Filter<R> {
    pub(crate) const fn text(
        label: &'static str,
        param: &'static str,
        placeholder: &'static str,
        value: fn(&R) -> &str,
    ) -> Self {
        Self {
            label,
            param,
            placeholder,
            value: FilterValue::Text(value),
        }
    }

    pub(crate) const fn gender(value: fn(&R) -> &str) -> Self {
        Self::text("Gender", "gender", "All Genders", value)
    }

    pub(crate) const fn age(value: fn(&R) -> &str) -> Self {
        Self::text("Age", "age", "All Ages", value)
    }

    pub(crate) const fn weight_class(value: fn(&R) -> &WeightClass) -> Self {
        Self {
            label: "Weight Class",
            param: "class",
            placeholder: "All Classes",
            value: FilterValue::WeightClass(value),
        }
    }

    pub(crate) const fn param(&self) -> &'static str {
        self.param
    }

    fn value_of<'a>(&self, row: &'a R) -> &'a str {
        match self.value {
            FilterValue::Text(value) => value(row),
            FilterValue::WeightClass(value) => value(row).as_str(),
        }
    }

    pub(crate) fn options(&self, rows: &[R]) -> Vec<String> {
        let values = rows.iter().map(|row| self.value_of(row));
        match self.value {
            FilterValue::Text(_) => filter_options(values),
            FilterValue::WeightClass(_) => weight_class_options(values),
        }
    }

    pub(crate) fn passes(&self, row: &R, choice: &str) -> bool {
        choice.is_empty() || self.value_of(row) == choice
    }

    pub(crate) fn offering(&self, options: Vec<String>) -> OfferedFilter {
        OfferedFilter {
            label: self.label,
            param: self.param,
            placeholder: self.placeholder,
            options,
        }
    }
}

pub(crate) struct OfferedFilter {
    label: &'static str,
    param: &'static str,
    placeholder: &'static str,
    options: Vec<String>,
}

pub(crate) fn known_choices(options: &[Vec<String>], in_address: &[String]) -> Vec<String> {
    options
        .iter()
        .zip(in_address)
        .map(|(values, choice)| {
            if values.contains(choice) {
                choice.clone()
            } else {
                String::new()
            }
        })
        .collect()
}

#[component]
pub(crate) fn FilterRow(
    filters: Vec<OfferedFilter>,
    chosen: Memo<Vec<String>>,
    page: PageAddress,
    #[prop(optional)] below_another: bool,
    #[prop(optional)] children: Option<Children>,
) -> impl IntoView {
    let class = if below_another {
        "data-filters data-filters-secondary"
    } else {
        "data-filters"
    };
    let selects = filters
        .into_iter()
        .enumerate()
        .map(|(index, filter)| {
            let param = filter.param;
            view! {
                <FilterSelect
                    label=filter.label
                    placeholder=filter.placeholder
                    values=filter.options
                    selected=Signal::derive(move || chosen.with(|chosen| chosen.get(index).cloned().unwrap_or_default()))
                    on_select=move |value: String| page.change(&[(param, value.as_str())], HistoryEntry::Push)
                />
            }
        })
        .collect_view();
    view! {
        <div class=class>
            {selects}
            {children.map(|children| children())}
        </div>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Lift {
        gender: &'static str,
        class: WeightClass,
    }

    const GENDER: Filter<Lift> = Filter::gender(|lift| lift.gender);
    const CLASS: Filter<Lift> = Filter::weight_class(|lift| &lift.class);

    fn lifts() -> [Lift; 4] {
        [
            ("Women", "+110kg"),
            ("Men", "65"),
            ("Women", "110+"),
            ("Men", "110kg"),
        ]
        .map(|(gender, class)| Lift {
            gender,
            class: WeightClass::from(class.to_owned()),
        })
    }

    #[test]
    fn a_filters_options_are_the_rows_own_values_once_each_in_its_order() {
        assert_eq!(GENDER.options(&lifts()), ["Men", "Women"]);
        assert_eq!(CLASS.options(&lifts()), ["65kg", "110kg", "110+kg"]);
        assert!(GENDER.options(&[]).is_empty());
    }

    #[test]
    fn a_choice_passes_the_rows_with_it_and_no_choice_passes_every_row() {
        let passed = |choice: &str| {
            lifts()
                .iter()
                .filter(|lift| CLASS.passes(lift, choice))
                .count()
        };
        assert_eq!(passed("110+kg"), 2);
        assert_eq!(passed("69kg"), 0);
        assert_eq!(passed(""), 4);
    }

    #[test]
    fn a_choice_in_the_address_counts_only_when_the_row_offers_it() {
        let options = [GENDER.options(&lifts()), CLASS.options(&lifts())];
        assert_eq!(
            known_choices(&options, &["Women".to_owned(), "70kg".to_owned()]),
            ["Women", ""]
        );
        assert_eq!(
            known_choices(&options, &["".to_owned(), "110+kg".to_owned()]),
            ["", "110+kg"]
        );
    }
}
