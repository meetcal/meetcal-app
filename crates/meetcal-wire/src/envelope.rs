use serde::de::{DeserializeOwned, Error};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::format::capitalized;

#[derive(Serialize)]
pub struct Request<'a, A: Serialize + ?Sized> {
    path: &'a str,
    args: &'a A,
    format: &'static str,
}

impl<'a, A: Serialize + ?Sized> Request<'a, A> {
    pub fn new(function: &'a str, args: &'a A) -> Self {
        Self {
            path: function,
            args,
            format: "json",
        }
    }
}

#[derive(Serialize)]
pub struct NoArgs {}

#[derive(Debug, Deserialize)]
#[serde(try_from = "Envelope<V>", bound = "V: Deserialize<'de>")]
pub enum Response<V> {
    Success { value: V },
    Error(FunctionError),
}

impl<V> Response<V> {
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Success { .. } => None,
            Self::Error(error) => error.status,
        }
    }

    pub fn value(self) -> Result<V, FunctionError> {
        match self {
            Self::Success { value } => Ok(value),
            Self::Error(error) => Err(error),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FunctionError {
    pub status: Option<u16>,
    pub code: Option<String>,
    pub said: Option<String>,
    pub message: String,
}

impl FunctionError {
    fn new(message: String, data: Option<&Value>) -> Self {
        let text = |field| data?.get(field)?.as_str().map(str::to_owned);
        Self {
            status: data.and_then(|data| whole_status(data.get("status")?)),
            code: text("code"),
            said: text("error"),
            message,
        }
    }

    pub fn refused(status: u16, said: &str) -> Self {
        Self {
            status: Some(status),
            code: None,
            said: Some(said.to_owned()),
            message: said.to_owned(),
        }
    }

    pub fn reason(&self) -> &str {
        self.said.as_deref().unwrap_or(&self.message)
    }

    pub fn sentence(&self) -> String {
        match &self.said {
            Some(said) => capitalized(said),
            None => format!("MeetCal could not answer: {}", self.message)
                .trim_end()
                .to_owned(),
        }
    }
}

impl std::fmt::Display for FunctionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.sentence())
    }
}

impl std::error::Error for FunctionError {}

fn whole_status(status: &Value) -> Option<u16> {
    status
        .as_f64()
        .filter(|status| status.fract() == 0.0 && (0.0..=f64::from(u16::MAX)).contains(status))
        .map(|status| status as u16)
}

#[derive(Deserialize)]
#[serde(bound = "V: Deserialize<'de>")]
struct Envelope<V> {
    status: String,
    #[serde(default = "nothing", deserialize_with = "sent")]
    value: Option<V>,
    #[serde(rename = "errorMessage", default)]
    error_message: Option<String>,
    #[serde(rename = "errorData", default)]
    error_data: Option<Value>,
}

fn nothing<V>() -> Option<V> {
    None
}

fn sent<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<V>, D::Error> {
    V::deserialize(deserializer).map(Some)
}

impl<V> TryFrom<Envelope<V>> for Response<V> {
    type Error = String;

    fn try_from(envelope: Envelope<V>) -> Result<Self, String> {
        match envelope.status.as_str() {
            "success" => envelope
                .value
                .map(|value| Self::Success { value })
                .ok_or_else(|| "a success answer without its value".to_owned()),
            "error" => envelope
                .error_message
                .map(|message| {
                    Self::Error(FunctionError::new(message, envelope.error_data.as_ref()))
                })
                .ok_or_else(|| "an error answer without errorMessage".to_owned()),
            other => Err(format!("unknown answer status {other}")),
        }
    }
}

const I64_RANGE: std::ops::Range<f64> = i64::MIN as f64..i64::MAX as f64;

pub fn whole_numbers_as_integers(value: Value) -> Value {
    match value {
        Value::Number(number) => match number.as_f64() {
            Some(float)
                if number.is_f64() && float.fract() == 0.0 && I64_RANGE.contains(&float) =>
            {
                Value::from(float as i64)
            }
            _ => Value::Number(number),
        },
        Value::Array(items) => items.into_iter().map(whole_numbers_as_integers).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(key, field)| (key, whole_numbers_as_integers(field)))
            .collect(),
        unchanged @ (Value::Null | Value::Bool(_) | Value::String(_)) => unchanged,
    }
}

pub fn read_value<T: DeserializeOwned>(value: Value) -> serde_json::Result<T> {
    serde_json::from_value(whole_numbers_as_integers(value))
}

pub fn whole_number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i64, D::Error> {
    let number = f64::deserialize(deserializer)?;
    let rounded = number.round();
    if I64_RANGE.contains(&rounded) {
        Ok(rounded as i64)
    } else {
        Err(D::Error::custom("a number that is not a whole number"))
    }
}

pub fn sent_or_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer)
}

pub const TAG_ARGUMENT: &str = "ifNoneMatch";

#[derive(Deserialize)]
pub struct TextAnswer {
    #[serde(default)]
    pub etag: Option<String>,
    #[serde(default)]
    pub json: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AnswerText {
    New { json: String, etag: Option<String> },
    AsKept,
}

impl TextAnswer {
    pub fn text(self, kept_etag: Option<&str>) -> Option<AnswerText> {
        match (self.json, self.etag) {
            (Some(json), etag) => Some(AnswerText::New { json, etag }),
            (None, Some(etag)) if kept_etag == Some(etag.as_str()) => Some(AnswerText::AsKept),
            (None, _) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fuzz_config, json_value, powers_of_two, same_numbers};
    use proptest::prelude::*;
    use serde_json::json;

    fn answer(value: Value) -> Response<Value> {
        serde_json::from_value(value).unwrap()
    }

    fn failed(message: &str, data: &Value) -> FunctionError {
        answer(json!({"status": "error", "errorMessage": message, "errorData": data}))
            .value()
            .unwrap_err()
    }

    #[test]
    fn a_request_names_its_function_arguments_and_format() {
        assert_eq!(
            serde_json::to_value(Request::new("meets:list", &json!({"now": 1}))).unwrap(),
            json!({"path": "meets:list", "args": {"now": 1}, "format": "json"})
        );
        assert_eq!(serde_json::to_value(NoArgs {}).unwrap(), json!({}));
    }

    #[test]
    fn a_success_carries_its_value_even_when_that_is_null() {
        assert_eq!(
            answer(json!({"status": "success", "value": null, "logLines": []}))
                .value()
                .unwrap(),
            Value::Null
        );
        for unreadable in [
            json!({"status": "success"}),
            json!({"status": "error", "errorData": {"status": 400}}),
            json!({"status": "later", "value": 1}),
            json!({"value": 1}),
            json!([]),
        ] {
            assert!(
                serde_json::from_value::<Response<Value>>(unreadable.clone()).is_err(),
                "{unreadable}"
            );
        }
    }

    #[test]
    fn an_error_says_what_the_server_said_or_that_it_failed() {
        let said = failed(
            "Server Error",
            &json!({"status": 400.0, "error": "year must be a four-digit year", "code": "bad_year"}),
        );
        assert_eq!(said.status, Some(400));
        assert_eq!(said.code.as_deref(), Some("bad_year"));
        assert_eq!(said.reason(), "year must be a four-digit year");
        assert_eq!(said.to_string(), "Year must be a four-digit year");
        let silent = failed("Server Error", &Value::Null);
        assert_eq!((silent.status, silent.code.as_deref()), (None, None));
        assert_eq!(silent.reason(), "Server Error");
        assert_eq!(silent.to_string(), "MeetCal could not answer: Server Error");
    }

    #[test]
    fn only_a_whole_status_is_one() {
        for (status, read) in [
            (json!(401), Some(401)),
            (json!(403.0), Some(403)),
            (json!("403"), None),
            (json!(403.5), None),
            (json!(-1), None),
            (json!(70_000), None),
            (Value::Null, None),
        ] {
            assert_eq!(
                failed("", &json!({"status": status})).status,
                read,
                "{status}"
            );
        }
        let success = answer(json!({"status": "success", "value": {"status": 403}}));
        assert_eq!(success.status(), None);
    }

    #[test]
    fn whole_numbers_in_value_answers_fit_integer_fields() {
        let read: (u64, f64, i64) = read_value(json!([3.0, 74.5, 67.0])).unwrap();
        assert_eq!(read, (3, 74.5, 67));
    }

    #[test]
    fn an_answer_is_its_new_text_or_the_kept_one_its_tag_names() {
        let sent = |etag: Option<&str>, json: Option<&str>| TextAnswer {
            etag: etag.map(str::to_owned),
            json: json.map(str::to_owned),
        };
        assert_eq!(
            sent(Some("v2"), Some("[1]")).text(Some("v1")),
            Some(AnswerText::New {
                json: "[1]".to_owned(),
                etag: Some("v2".to_owned())
            })
        );
        assert_eq!(
            sent(None, Some("[1]")).text(None),
            Some(AnswerText::New {
                json: "[1]".to_owned(),
                etag: None
            })
        );
        assert_eq!(
            sent(Some("v1"), None).text(Some("v1")),
            Some(AnswerText::AsKept)
        );
        assert_eq!(sent(Some("v2"), None).text(Some("v1")), None);
        assert_eq!(sent(Some("v1"), None).text(None), None);
        assert_eq!(sent(None, None).text(Some("v1")), None);
    }

    fn whole(value: Value) -> serde_json::Result<i64> {
        whole_number(value)
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn whole_floats_become_the_same_integers_and_nothing_else_changes(value in json_value()) {
            let read = whole_numbers_as_integers(value.clone());
            prop_assert!(same_numbers(&value, &read), "{value} read as {read}");
            prop_assert_eq!(whole_numbers_as_integers(read.clone()), read);
        }

        #[test]
        fn a_whole_number_field_reads_its_rounded_value_or_refuses_it(
            float in prop_oneof![any::<f64>(), powers_of_two()],
        ) {
            match whole(json!(float)) {
                Ok(read) => prop_assert_eq!(i128::from(read), float.round() as i128),
                Err(_) => prop_assert!(
                    !float.is_finite() || float.round().abs() >= i64::MAX as f64,
                    "{float} refused"
                ),
            }
        }

        #[test]
        fn a_function_error_carries_its_status_only_when_it_is_one(
            message in ".{0,40}",
            data in prop_oneof![
                json_value(),
                prop_oneof![any::<f64>(), powers_of_two(), (0.0_f64..70_000.0).prop_map(f64::trunc)]
                    .prop_map(|status| json!({ "status": status, "error": "refused" })),
            ],
        ) {
            let status = data
                .get("status")
                .and_then(Value::as_f64)
                .filter(|status| status.fract() == 0.0 && (0.0..=65_535.0).contains(status))
                .map(|status| status as u16);
            let error = failed(&message, &data);
            prop_assert_eq!(error.status, status);
            let said = data.get("error").and_then(Value::as_str);
            prop_assert_eq!(error.reason(), said.unwrap_or(&message));
        }

        #[test]
        fn any_json_is_a_response_or_an_error_without_panicking(envelope in json_value(), value in json_value()) {
            let _ = serde_json::from_value::<Response<Value>>(envelope);
            let success = answer(json!({ "status": "success", "value": value }));
            prop_assert_eq!(success.value().unwrap(), value);
        }
    }
}
