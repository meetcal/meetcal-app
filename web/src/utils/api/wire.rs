use super::{Body, Query, QueryResponse, answered, read_body, whole_numbers_as_integers};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json, value::RawValue};

macro_rules! wire_fixture {
    ($name:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../fixtures/wire/",
            $name,
            ".json"
        ))
    };
}

pub(crate) use wire_fixture;

const SOMETIMES_OMITTED: &[(&str, &str)] = &[
    ("results:byMeet", "lifter_id"),
    ("results:search", "lifter_id"),
    ("scheduleBuilder:draft", "fromSession"),
    ("scheduleBuilder:draft", "fromPlatform"),
    ("scheduleBuilder:draft", "occurrence"),
    ("scheduleBuilder:preview", "changes"),
    ("scheduleBuilder:preview", "locked"),
    ("scheduleBuilder:preview", "lockedPlatforms"),
    ("scheduleBuilder:preview", "withdrawn"),
];

#[derive(Deserialize)]
struct Fixture {
    function: String,
    encoding: String,
    answers: Vec<Answer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    #[serde(default)]
    hidden_federations: bool,
    body: Value,
}

fn as_convex_sends(value: Value) -> Value {
    match value {
        Value::Number(number) => number
            .as_f64()
            .filter(|_| !number.is_f64())
            .map_or(Value::Number(number), Value::from),
        Value::Array(items) => items.into_iter().map(as_convex_sends).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(key, field)| (key, as_convex_sends(field)))
            .collect(),
        other @ (Value::Null | Value::Bool(_) | Value::String(_)) => other,
    }
}

fn bodies(function: &str, encoding: Body, fixture: &str) -> Vec<Value> {
    let fixture: Fixture = serde_json::from_str(fixture).unwrap();
    assert_eq!(fixture.function, function);
    let recorded = match encoding {
        Body::Value => "value",
        Body::JsonText => "jsonText",
    };
    assert_eq!(fixture.encoding, recorded, "{function}");
    fixture
        .answers
        .into_iter()
        .filter(|answer| !answer.hidden_federations)
        .map(|answer| answer.body)
        .collect()
}

fn sent(encoding: Body, body: Value) -> Box<RawValue> {
    let value = match encoding {
        Body::Value => as_convex_sends(body),
        Body::JsonText => json!({ "etag": "\"wire-fixture\"", "json": body.to_string() }),
    };
    RawValue::from_string(value.to_string()).unwrap()
}

pub(crate) fn read<T: DeserializeOwned>(query: Query, fixture: &str) -> Vec<T> {
    let bodies = bodies(query.function, query.body, fixture);
    assert_every_key_read_is_required::<T>(query.function, &bodies);
    bodies
        .into_iter()
        .map(|body| read_body(query, &sent(query.body, body)).unwrap())
        .collect()
}

pub(crate) fn read_function<T: DeserializeOwned>(function: &str, fixture: &str) -> Vec<T> {
    assert_every_key_read_is_required::<T>(function, &bodies(function, Body::Value, fixture));
    responses(function, fixture)
        .into_iter()
        .map(|response| answered(function, response).unwrap().unwrap())
        .collect()
}

pub(super) fn responses(function: &str, fixture: &str) -> Vec<QueryResponse> {
    bodies(function, Body::Value, fixture)
        .into_iter()
        .map(|body| QueryResponse::Success {
            value: sent(Body::Value, body),
        })
        .collect()
}

fn parses<T: DeserializeOwned>(body: &Value) -> bool {
    serde_json::from_value::<T>(whole_numbers_as_integers(body.clone())).is_ok()
}

fn objects_in(value: &Value, at: String, found: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            for (key, field) in fields {
                let key = key.replace('~', "~0").replace('/', "~1");
                objects_in(field, format!("{at}/{key}"), found);
            }
            found.push(at);
        }
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                objects_in(item, format!("{at}/{index}"), found);
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

fn with_object(body: &Value, at: &str, change: impl FnOnce(&mut Fields)) -> Value {
    let mut changed = body.clone();
    change(changed.pointer_mut(at).unwrap().as_object_mut().unwrap());
    changed
}

type Fields = serde_json::Map<String, Value>;

fn is_read<T: DeserializeOwned>(body: &Value, at: &str, key: &str) -> bool {
    [
        json!({ "never": ["sent"] }),
        json!("never sent"),
        json!([[false]]),
    ]
    .into_iter()
    .any(|wrong| {
        !parses::<T>(&with_object(body, at, |fields| {
            fields.insert(key.to_owned(), wrong);
        }))
    })
}

fn optional_keys<T: DeserializeOwned>(body: &Value) -> Vec<String> {
    assert!(parses::<T>(body), "{body}");
    let mut objects = Vec::new();
    objects_in(body, String::new(), &mut objects);
    let mut optional = Vec::new();
    for at in objects {
        if is_read::<T>(body, &at, "a key no answer has") {
            continue;
        }
        let keys = body.pointer(&at).unwrap().as_object().unwrap().keys();
        optional.extend(
            keys.filter(|key| {
                is_read::<T>(body, &at, key)
                    && parses::<T>(&with_object(body, &at, |fields| {
                        fields.remove(*key);
                    }))
            })
            .cloned(),
        );
    }
    optional.sort();
    optional.dedup();
    optional
}

fn assert_every_key_read_is_required<T: DeserializeOwned>(function: &str, bodies: &[Value]) {
    let mut optional = bodies
        .iter()
        .flat_map(optional_keys::<T>)
        .collect::<Vec<_>>();
    optional.sort();
    optional.dedup();
    let omitted = SOMETIMES_OMITTED
        .iter()
        .filter(|(named, _)| *named == function)
        .map(|(_, key)| (*key).to_owned())
        .collect::<Vec<_>>();
    for key in &optional {
        assert!(
            omitted.contains(key),
            "{function} always sends {key}, and an answer that lost it would still be read"
        );
    }
    for key in &omitted {
        assert!(
            optional.contains(key),
            "{function} no longer reads {key} as one that may be missing"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{actions, queries, sent_or_null};
    use crate::utils::sources::{rust_files, without_tests};

    const NOTHING_TO_READ: &[&str] = &["scheduleBuilder:saveDraft", "scheduleBuilder:deleteDraft"];

    #[test]
    fn a_key_read_with_a_default_or_as_a_bare_option_is_found() {
        #[derive(Deserialize)]
        #[expect(dead_code, reason = "only whether each field is read matters here")]
        struct Row {
            required: u32,
            #[serde(default)]
            defaulted: u32,
            bare: Option<u32>,
            #[serde(deserialize_with = "sent_or_null")]
            nullable: Option<u32>,
        }
        let body =
            json!([{ "required": 1, "defaulted": 2, "bare": null, "nullable": null, "unread": 5 }]);
        assert_eq!(optional_keys::<Vec<Row>>(&body), ["bare", "defaulted"]);
    }

    fn is_function_name(text: &str) -> bool {
        text.split_once(':').is_some_and(|(module, function)| {
            [module, function].into_iter().all(|part| {
                !part.is_empty() && part.chars().all(|letter| letter.is_ascii_alphanumeric())
            })
        })
    }

    #[test]
    fn every_function_the_website_calls_is_read_from_its_fixture() {
        let files = rust_files();
        let mut called = queries::ALL
            .iter()
            .map(|query| query.function.to_owned())
            .chain(actions::ALL.iter().map(|action| action.function.to_owned()))
            .collect::<Vec<_>>();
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
            let fixture = format!("wire_fixture!(\"{}\")", function.replace(':', "."));
            let read = files.iter().any(|(_, source)| source.contains(&fixture));
            assert_ne!(
                read,
                NOTHING_TO_READ.contains(&function.as_str()),
                "{function}"
            );
        }
    }
}
