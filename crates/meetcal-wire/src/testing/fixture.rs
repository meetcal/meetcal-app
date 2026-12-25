use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

use super::project_file;
use crate::query::{Body, PremiumAction, Query};

const SOMETIMES_OMITTED: &[(&str, &str)] = &[
    ("results:byMeet", "lifter_id"),
    ("results:search", "lifter_id"),
];

#[derive(Deserialize)]
struct Recorded {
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

pub struct Fixture {
    recorded: Recorded,
    sometimes_omitted: Vec<String>,
}

pub fn fixture(function: &str) -> Fixture {
    let file = format!("fixtures/wire/{}.json", function.replace(':', "."));
    let recorded: Recorded = serde_json::from_str(&project_file(&file)).unwrap();
    assert_eq!(recorded.function, function, "{file}");
    Fixture {
        recorded,
        sometimes_omitted: SOMETIMES_OMITTED
            .iter()
            .filter(|(named, _)| *named == function)
            .map(|(_, key)| (*key).to_owned())
            .collect(),
    }
}

impl Fixture {
    pub fn without_hidden_federations(mut self) -> Self {
        self.recorded
            .answers
            .retain(|answer| !answer.hidden_federations);
        self
    }

    pub fn sometimes_omitting(mut self, keys: &[&str]) -> Self {
        self.sometimes_omitted
            .extend(keys.iter().map(|key| (*key).to_owned()));
        self
    }

    pub fn read<A: DeserializeOwned>(self, query: Query<A>) -> Vec<A> {
        assert_eq!(self.recorded.function, query.function);
        let recorded = match self.recorded.encoding.as_str() {
            "value" => query.body == Body::Value,
            "jsonText" => query.body != Body::Value,
            other => panic!("{} is recorded as {other}", query.function),
        };
        assert!(recorded, "{} is not a {:?}", query.function, query.body);
        self.assert_every_key_read_is_required(query);
        self.recorded
            .answers
            .iter()
            .map(|answer| {
                query
                    .read(sent(query.body, &answer.body))
                    .unwrap_or_else(|error| panic!("{}: {error}", query.function))
            })
            .collect()
    }

    pub fn read_action<A: DeserializeOwned>(self, action: PremiumAction<A>) -> Vec<A> {
        self.read(Query::value(action.function))
    }

    pub fn read_values<A: DeserializeOwned>(self) -> Vec<A> {
        let function: &'static str = self.recorded.function.clone().leak();
        self.read(Query::value(function))
    }

    pub fn envelopes(&self) -> Vec<Value> {
        assert_eq!(
            self.recorded.encoding, "value",
            "{}",
            self.recorded.function
        );
        self.recorded
            .answers
            .iter()
            .map(|answer| json!({ "status": "success", "value": sent(Body::Value, &answer.body) }))
            .collect()
    }

    fn assert_every_key_read_is_required<A: DeserializeOwned>(&self, query: Query<A>) {
        let mut optional: Vec<String> = self
            .recorded
            .answers
            .iter()
            .flat_map(|answer| optional_keys(&answer.body, |body| parses(query, body)))
            .collect();
        optional.sort();
        optional.dedup();
        for key in &optional {
            assert!(
                self.sometimes_omitted.contains(key),
                "{} always sends {key}, and an answer that lost it would still be read",
                query.function
            );
        }
        for key in &self.sometimes_omitted {
            assert!(
                optional.contains(key),
                "{} no longer reads {key} as one that may be missing",
                query.function
            );
        }
    }
}

fn sent(body: Body, answer: &Value) -> Value {
    match body {
        Body::Value => as_convex_sends(answer.clone()),
        Body::JsonText | Body::Revalidated => {
            json!({ "etag": "\"wire-fixture\"", "json": answer.to_string() })
        }
    }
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

fn parses<A: DeserializeOwned>(query: Query<A>, body: &Value) -> bool {
    query.read(sent(query.body, body)).is_ok()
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

fn with_object(body: &Value, at: &str, change: impl FnOnce(&mut Map<String, Value>)) -> Value {
    let mut changed = body.clone();
    change(changed.pointer_mut(at).unwrap().as_object_mut().unwrap());
    changed
}

fn optional_keys(body: &Value, parses: impl Fn(&Value) -> bool) -> Vec<String> {
    assert!(parses(body), "{body}");
    let is_read = |at: &str, key: &str| {
        [
            json!({ "never": ["sent"] }),
            json!("never sent"),
            json!([[false]]),
        ]
        .into_iter()
        .any(|wrong| {
            !parses(&with_object(body, at, |fields| {
                fields.insert(key.to_owned(), wrong);
            }))
        })
    };
    let mut objects = Vec::new();
    objects_in(body, String::new(), &mut objects);
    let mut optional = Vec::new();
    for at in objects {
        if is_read(&at, "a key no answer has") {
            continue;
        }
        let keys = body.pointer(&at).unwrap().as_object().unwrap().keys();
        optional.extend(
            keys.filter(|key| {
                is_read(&at, key)
                    && parses(&with_object(body, &at, |fields| {
                        fields.remove(*key);
                    }))
            })
            .cloned(),
        );
    }
    optional
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::envelope::sent_or_null;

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

    const ROWS: Query<Vec<Row>> = Query::text("testing:rows");

    fn rows() -> Fixture {
        Fixture {
            recorded: Recorded {
                function: ROWS.function.to_owned(),
                encoding: "jsonText".to_owned(),
                answers: vec![Answer {
                    hidden_federations: false,
                    body: json!([{ "required": 1, "defaulted": 2, "bare": null, "nullable": null, "unread": 5 }]),
                }],
            },
            sometimes_omitted: Vec::new(),
        }
    }

    #[test]
    fn a_key_read_with_a_default_or_as_a_bare_option_is_found() {
        assert_eq!(
            rows().sometimes_omitting(&["bare", "defaulted"]).read(ROWS)[0].len(),
            1
        );
    }

    #[test]
    #[should_panic(expected = "testing:rows always sends defaulted")]
    fn a_key_that_could_go_missing_unnoticed_is_refused() {
        rows().sometimes_omitting(&["bare"]).read(ROWS);
    }

    #[test]
    #[should_panic(expected = "testing:rows no longer reads required as one that may be missing")]
    fn a_key_listed_as_omitted_has_to_be_read_so() {
        rows()
            .sometimes_omitting(&["bare", "defaulted", "required"])
            .read(ROWS);
    }

    #[test]
    #[should_panic(expected = "testing:rows is not a Value")]
    fn an_answer_is_read_in_the_encoding_it_was_recorded_in() {
        rows().read(Query::<Vec<Row>>::value(ROWS.function));
    }

    #[test]
    fn value_answers_are_sent_with_floats_as_convex_sends_them() {
        let envelopes = fixture("results:groupYears").envelopes();
        assert!(!envelopes.is_empty());
        assert_eq!(
            as_convex_sends(json!({"a": [1, 2.5, "x"]})).to_string(),
            r#"{"a":[1.0,2.5,"x"]}"#
        );
    }

    #[test]
    fn answers_with_hidden_federations_can_be_left_out() {
        let all = fixture("results:search").recorded.answers.len();
        let shown = fixture("results:search").without_hidden_federations();
        assert_eq!((all, shown.recorded.answers.len()), (9, 6));
    }
}
