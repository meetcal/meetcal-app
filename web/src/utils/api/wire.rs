use super::QueryResponse;
use meetcal_wire::query::Query;
use meetcal_wire::testing::{self, Fixture};
use serde::de::DeserializeOwned;

pub(crate) fn fixture(function: &str) -> Fixture {
    testing::fixture(function).without_hidden_federations()
}

pub(crate) fn read<T: DeserializeOwned>(query: Query<T>) -> Vec<T> {
    fixture(query.function).read(query)
}

pub(super) fn responses(function: &str) -> Vec<QueryResponse> {
    fixture(function)
        .envelopes()
        .iter()
        .map(|envelope| serde_json::from_str(&envelope.to_string()).unwrap())
        .collect()
}

#[cfg(test)]
mod tests {
    use crate::utils::api::queries;
    use crate::utils::sources::{rust_files, without_tests};
    use meetcal_wire::query::{REFRESH_ENTITLEMENT, actions};

    const NOTHING_TO_READ: &[&str] = &["scheduleBuilder:saveDraft", "scheduleBuilder:deleteDraft"];

    fn is_function_name(text: &str) -> bool {
        text.split_once(':').is_some_and(|(module, function)| {
            [module, function].into_iter().all(|part| {
                !part.is_empty() && part.chars().all(|letter| letter.is_ascii_alphanumeric())
            })
        })
    }

    #[test]
    fn every_function_only_the_website_calls_is_read_from_its_fixture() {
        let files = rust_files();
        let mut called = vec![queries::CLUB_MEETS.function.to_owned()];
        for (path, source) in &files {
            if path.contains("utils/api/") && !path.ends_with("catalog.rs") {
                called.extend(
                    without_tests(path, source)
                        .split('"')
                        .skip(1)
                        .step_by(2)
                        .filter(|text| is_function_name(text))
                        .map(str::to_owned),
                );
            }
        }
        assert!(called.contains(&"schedulePublications:publish".to_owned()));
        for function in called {
            let fixture = format!("fixture(\"{function}\")");
            let read = files.iter().any(|(_, source)| source.contains(&fixture));
            assert_ne!(
                read,
                NOTHING_TO_READ.contains(&function.as_str()),
                "{function}"
            );
        }
    }

    #[test]
    fn a_function_the_shared_crate_names_is_not_named_again() {
        let shared = queries::ALL
            .iter()
            .map(|(function, _)| *function)
            .chain([actions::WSO_ELITE.function, REFRESH_ENTITLEMENT])
            .collect::<Vec<_>>();
        for (path, source) in rust_files() {
            if path.ends_with("api/catalog.rs") {
                continue;
            }
            for function in without_tests(&path, &source).split('"').skip(1).step_by(2) {
                assert!(
                    !shared.contains(&function),
                    "{path} names {function}, which meetcal-wire declares"
                );
            }
        }
    }
}
