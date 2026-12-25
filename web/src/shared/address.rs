use super::loading::Load;
use leptos::prelude::*;
use leptos_router::NavigateOptions;
use leptos_router::hooks::{use_location, use_navigate, use_query_map};
use leptos_router::params::ParamsMap;

use crate::routes::catalog::DataPageLink;
use crate::utils::url::address;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HistoryEntry {
    Push,
    Replace,
}

fn with_changes(current: &[(String, String)], changes: &[(&str, &str)]) -> Vec<(String, String)> {
    let replaced = current.iter().map(|(name, value)| {
        let value = changes
            .iter()
            .find(|(changed, _)| *changed == name.as_str())
            .map_or(value.as_str(), |(_, new)| *new);
        (name.clone(), value.to_owned())
    });
    let added = changes
        .iter()
        .filter(|(changed, _)| !current.iter().any(|(name, _)| name == changed))
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()));
    replaced.chain(added).collect()
}

pub(crate) fn query_param(name: &'static str) -> Memo<String> {
    let query = use_query_map();
    Memo::new(move |_| {
        query
            .with(|params| params.get(name))
            .unwrap_or_default()
            .trim()
            .to_owned()
    })
}

pub(crate) fn chosen(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

pub(crate) fn draft_of<F>(shown: impl Fn() -> F + Send + Sync + 'static) -> RwSignal<F>
where
    F: Send + Sync + 'static,
{
    let fields = RwSignal::new(untrack(&shown));
    Effect::new(move |earlier: Option<()>| {
        let shown = shown();
        if earlier.is_some() {
            fields.set(shown);
        }
    });
    fields
}

#[derive(Clone, Copy)]
pub(crate) struct PageAddress {
    path: &'static str,
    query: Memo<ParamsMap>,
    go: Callback<(String, HistoryEntry)>,
}

impl PageAddress {
    pub(crate) fn show(&self, params: &[(&str, &str)], entry: HistoryEntry) {
        self.go.run((address(self.path, params), entry));
    }

    pub(crate) fn ask<K, T>(&self, load: Load<K, T>, asked: &K, params: &[(&str, &str)])
    where
        K: Clone + PartialEq + Send + Sync + 'static,
        T: Send + Sync + 'static,
    {
        if load.asks(asked) {
            load.retry();
        } else {
            self.show(params, HistoryEntry::Push);
        }
    }

    pub(crate) fn change(&self, changes: &[(&str, &str)], entry: HistoryEntry) {
        let current = self.query.with_untracked(|params| {
            params
                .latest_values()
                .map(|(name, value)| (name.to_string(), value.to_owned()))
                .collect::<Vec<_>>()
        });
        let params = with_changes(&current, changes);
        let params = params
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect::<Vec<_>>();
        self.show(&params, entry);
    }
}

fn browser_address() -> Option<String> {
    let location = web_sys::window()?.location();
    Some(format!(
        "{}{}",
        location.pathname().ok()?,
        location.search().ok()?
    ))
}

const ROUTER_SETTLE_MS: u64 = 300;

fn router_stopped_short_of(
    to: &str,
    browser_before: Option<&str>,
    browser_now: Option<&str>,
    router_now: &str,
) -> bool {
    browser_before.is_some()
        && browser_now == browser_before
        && browser_before != Some(to)
        && router_now == to
}

fn write_to_history(to: &str, entry: HistoryEntry) {
    let Some(history) = web_sys::window().and_then(|window| window.history().ok()) else {
        return;
    };
    let no_state = wasm_bindgen::JsValue::NULL;
    let _ = match entry {
        HistoryEntry::Push => history.push_state_with_url(&no_state, "", Some(to)),
        HistoryEntry::Replace => history.replace_state_with_url(&no_state, "", Some(to)),
    };
}

pub(crate) fn use_page_address(page: DataPageLink) -> PageAddress {
    let navigate = use_navigate();
    let location = use_location();
    PageAddress {
        path: page.path,
        query: use_query_map(),
        go: Callback::new(move |(to, entry): (String, HistoryEntry)| {
            let browser_before = browser_address();
            navigate(
                &to,
                NavigateOptions {
                    replace: entry == HistoryEntry::Replace,
                    scroll: false,
                    ..NavigateOptions::default()
                },
            );
            set_timeout(
                move || {
                    let search = location.search.get_untracked();
                    let router_now = if search.is_empty() {
                        location.pathname.get_untracked()
                    } else {
                        format!(
                            "{}?{}",
                            location.pathname.get_untracked(),
                            search.trim_start_matches('?')
                        )
                    };
                    if router_stopped_short_of(
                        &to,
                        browser_before.as_deref(),
                        browser_address().as_deref(),
                        &router_now,
                    ) {
                        write_to_history(&to, entry);
                    }
                },
                std::time::Duration::from_millis(ROUTER_SETTLE_MS),
            );
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_replaces_its_choices_in_place_adds_new_ones_and_keeps_the_rest() {
        let current = vec![
            ("wso".to_owned(), "Carolina".to_owned()),
            ("gender".to_owned(), "Women".to_owned()),
            ("sort".to_owned(), "total_desc".to_owned()),
        ];
        assert_eq!(
            with_changes(&current, &[("gender", "Men"), ("class", "69kg")]),
            vec![
                ("wso".to_owned(), "Carolina".to_owned()),
                ("gender".to_owned(), "Men".to_owned()),
                ("sort".to_owned(), "total_desc".to_owned()),
                ("class".to_owned(), "69kg".to_owned()),
            ]
        );
        let cleared = with_changes(&current, &[("gender", "")]);
        let cleared = cleared
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect::<Vec<_>>();
        assert_eq!(
            address("/wso-records", &cleared),
            "/wso-records?wso=Carolina&sort=total_desc"
        );
    }

    #[test]
    fn an_address_carries_only_the_choices_that_are_set() {
        assert_eq!(address("/wrapped", &[]), "/wrapped");
        assert_eq!(
            address("/wrapped", &[("athlete", " "), ("year", "")]),
            "/wrapped"
        );
        assert_eq!(
            address("/wrapped", &[("athlete", " Ann Lee "), ("year", "2026")]),
            "/wrapped?athlete=Ann%20Lee&year=2026"
        );
        assert_eq!(
            address("/club-dashboard", &[("club", "Test Barbell"), ("meet", "")]),
            "/club-dashboard?club=Test%20Barbell"
        );
    }

    #[test]
    fn history_is_written_only_when_the_router_moved_and_the_browser_did_not() {
        let smith = "/wrapped?athlete=Smith";
        let lee = "/wrapped?athlete=Lee";
        assert!(router_stopped_short_of(smith, Some(lee), Some(lee), smith));
        let browser_followed = Some(smith);
        assert!(!router_stopped_short_of(
            smith,
            Some(lee),
            browser_followed,
            smith
        ));
        let visitor_went_back_meanwhile = lee;
        assert!(!router_stopped_short_of(
            smith,
            Some(lee),
            Some(lee),
            visitor_went_back_meanwhile
        ));
        assert!(!router_stopped_short_of(
            smith,
            Some(smith),
            Some(smith),
            smith
        ));
        assert!(!router_stopped_short_of(smith, None, None, smith));
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    fn decoded(encoded: &str) -> Option<String> {
        let mut bytes = Vec::new();
        let mut rest = encoded.as_bytes();
        while let [first, tail @ ..] = rest {
            if *first == b'%' {
                let hex = std::str::from_utf8(tail.get(..2)?).ok()?;
                bytes.push(u8::from_str_radix(hex, 16).ok()?);
                rest = tail.get(2..)?;
            } else {
                bytes.push(*first);
                rest = tail;
            }
        }
        String::from_utf8(bytes).ok()
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn every_choice_set_survives_the_address_and_blank_ones_are_left_out(
            choices in prop::collection::vec(("[a-z]{1,8}", ".{0,16}"), 0..5),
        ) {
            let params: Vec<(&str, &str)> =
                choices.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
            let written = address("/rankings", &params);
            let expected: Vec<(String, String)> = choices
                .iter()
                .filter(|(_, value)| !value.trim().is_empty())
                .map(|(name, value)| (name.clone(), value.trim().to_owned()))
                .collect();
            let Some((path, query)) = written.split_once('?') else {
                prop_assert_eq!(written, "/rankings");
                prop_assert!(expected.is_empty());
                return Ok(());
            };
            prop_assert_eq!(path, "/rankings");
            let read: Vec<(String, String)> = query
                .split('&')
                .map(|pair| {
                    let (name, value) = pair.split_once('=').unwrap();
                    (name.to_owned(), decoded(value).unwrap())
                })
                .collect();
            prop_assert_eq!(read, expected);
            let unreserved = query
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.~%=&".contains(&byte));
            prop_assert!(unreserved, "{}", query);
        }

        #[test]
        fn a_change_keeps_every_other_choice_and_sets_its_own(
            current in prop::collection::btree_map("[a-c]{1,2}", "[a-z]{0,4}", 0..5),
            changes in prop::collection::btree_map("[a-d]{1,2}", "[a-z]{0,4}", 0..4),
        ) {
            let current: Vec<(String, String)> = current.into_iter().collect();
            let changes: Vec<(&str, &str)> =
                changes.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
            let changed = with_changes(&current, &changes);
            for (name, value) in &changed {
                let from_change = changes.iter().find(|(changed, _)| changed == name).map(|(_, new)| *new);
                let from_current = current.iter().find(|(kept, _)| kept == name).map(|(_, old)| old.as_str());
                prop_assert_eq!(Some(value.as_str()), from_change.or(from_current));
            }
            for (name, _) in current.iter() {
                prop_assert_eq!(changed.iter().filter(|(kept, _)| kept == name).count(), 1);
            }
            for (name, _) in &changes {
                prop_assert_eq!(changed.iter().filter(|(set, _)| set == name).count(), 1);
            }
        }
    }
}
