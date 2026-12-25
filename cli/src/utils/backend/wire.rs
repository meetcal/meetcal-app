use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use super::catalog::{Body, Query};

pub(crate) fn whole_number<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<i64, D::Error> {
    let number = f64::deserialize(deserializer)?;
    let rounded = number.round();
    if !(i64::MIN as f64..i64::MAX as f64).contains(&rounded) {
        return Err(serde::de::Error::custom(format!(
            "{number} is not a whole number"
        )));
    }
    Ok(rounded as i64)
}

#[derive(Debug)]
pub(crate) struct FunctionError {
    pub(crate) function: String,
    pub(crate) status: Option<u16>,
    pub(crate) reason: String,
}

impl std::fmt::Display for FunctionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "MeetCal could not answer {}: {}",
            self.function, self.reason
        )
    }
}

impl std::error::Error for FunctionError {}

impl FunctionError {
    pub(crate) fn status_of(error: &anyhow::Error) -> Option<u16> {
        error
            .chain()
            .find_map(|cause| cause.downcast_ref::<FunctionError>())
            .and_then(|failed| failed.status)
    }
}

#[derive(Serialize)]
pub(super) struct QueryRequest<'a, A: Serialize + ?Sized> {
    pub(super) path: &'a str,
    pub(super) args: &'a A,
    pub(super) format: &'static str,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub(super) enum QueryResponse {
    Success {
        value: Value,
    },
    Error {
        #[serde(rename = "errorMessage")]
        error_message: String,
        #[serde(rename = "errorData", default)]
        error_data: Option<Value>,
    },
}

impl QueryResponse {
    pub(super) fn function_error_status(&self) -> Option<u16> {
        let QueryResponse::Error {
            error_data: Some(data),
            ..
        } = self
        else {
            return None;
        };
        data.get("status")
            .and_then(Value::as_f64)
            .filter(|status| status.fract() == 0.0 && (0.0..=f64::from(u16::MAX)).contains(status))
            .map(|status| status as u16)
    }
}

#[derive(Serialize)]
pub struct NoArgs {}

pub(super) fn read_function_value<T: DeserializeOwned>(function: &str, value: Value) -> Result<T> {
    serde_json::from_value(whole_numbers_as_integers(value))
        .with_context(|| format!("Unexpected answer from MeetCal {function}"))
}

pub(super) fn whole_numbers_as_integers(value: Value) -> Value {
    match value {
        Value::Number(number) => match number.as_f64() {
            Some(float)
                if number.is_f64()
                    && float.fract() == 0.0
                    && (i64::MIN as f64..i64::MAX as f64).contains(&float) =>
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
        other @ (Value::Null | Value::Bool(_) | Value::String(_)) => other,
    }
}

pub(super) fn answer_value(function: &str, answer: QueryResponse) -> Result<Value> {
    let status = answer.function_error_status();
    match answer {
        QueryResponse::Success { value } => Ok(value),
        QueryResponse::Error {
            error_message,
            error_data,
        } => {
            let reason = error_data
                .as_ref()
                .and_then(|data| data.get("error"))
                .and_then(Value::as_str)
                .unwrap_or(&error_message)
                .to_string();
            Err(FunctionError {
                function: function.to_string(),
                status,
                reason,
            }
            .into())
        }
    }
}

pub(super) fn read_answer<T: DeserializeOwned>(query: Query, answer: QueryResponse) -> Result<T> {
    let value = answer_value(query.function, answer)?;
    match query.body {
        Body::Value => serde_json::from_value(whole_numbers_as_integers(value))
            .with_context(|| format!("Unexpected answer from MeetCal query {}", query.function)),
        Body::JsonText | Body::Revalidated => {
            let text = value.get("json").and_then(Value::as_str).ok_or_else(|| {
                anyhow!("MeetCal query {} answered without its body", query.function)
            })?;
            serde_json::from_str(text)
                .with_context(|| format!("Unexpected answer from MeetCal query {}", query.function))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn answer(value: Value) -> QueryResponse {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn value_answers_are_the_body() {
        let rows: Vec<String> = read_answer(
            Query::value("test:value"),
            answer(json!({"status": "success", "value": ["a", "b"], "logLines": []})),
        )
        .unwrap();
        assert_eq!(rows, ["a", "b"]);
    }

    #[test]
    fn whole_numbers_in_value_answers_fit_integer_fields() {
        #[derive(Deserialize)]
        struct Stats {
            gold_medals: u64,
            total_weight_lifted: f64,
            snatch_make_rate: i64,
        }
        let stats: Stats = read_answer(
            Query::value("reference:clubMeetStats"),
            answer(json!({"status": "success", "value": {
                "gold_medals": 3.0, "total_weight_lifted": 74.5, "snatch_make_rate": 67.0
            }})),
        )
        .unwrap();
        assert_eq!(stats.gold_medals, 3);
        assert_eq!(stats.total_weight_lifted, 74.5);
        assert_eq!(stats.snatch_make_rate, 67);
    }

    #[test]
    fn a_text_answer_without_its_body_is_an_error() {
        let error = read_answer::<Vec<u32>>(
            Query::text("test:text"),
            answer(json!({"status": "success", "value": {"etag": "\"x\""}})),
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "MeetCal query test:text answered without its body"
        );
    }

    #[test]
    fn function_errors_explain_themselves() {
        let error = read_answer::<Value>(
            Query::value("reference:nationalRankingsByYear"),
            answer(json!({
                "status": "error",
                "errorMessage": "Server Error",
                "errorData": {"status": 400, "error": "year must be a four-digit year"}
            })),
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "MeetCal could not answer reference:nationalRankingsByYear: year must be a four-digit year"
        );
    }

    #[test]
    fn function_errors_carry_their_status() {
        let failed = |data: Value| {
            answer(json!({"status": "error", "errorMessage": "Server Error", "errorData": data}))
        };
        for (data, status) in [
            (
                json!({"status": 401, "error": "access pass required"}),
                Some(401),
            ),
            (
                json!({"status": 403.0, "error": "access pass expired"}),
                Some(403),
            ),
            (json!({"status": "403"}), None),
            (json!({"status": 403.5}), None),
            (json!({"error": "no status"}), None),
        ] {
            let answer = failed(data.clone());
            assert_eq!(answer.function_error_status(), status, "{data}");
            let error = answer_value("test:fn", answer).unwrap_err();
            assert_eq!(FunctionError::status_of(&error), status, "{data}");
        }
        let success = answer(json!({"status": "success", "value": {"status": 403}}));
        assert_eq!(success.function_error_status(), None);
        assert_eq!(
            FunctionError::status_of(&anyhow!("not a function error")),
            None
        );
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::{fuzz_config, json_value, powers_of_two, same_numbers};
    use proptest::prelude::*;
    use serde_json::json;

    const READ: Query = Query::value("properties:read");
    const READ_TEXT: Query = Query::text("properties:readText");

    fn holds_no_whole_float_an_integer_holds(value: &Value) -> bool {
        match value {
            Value::Number(number) => number.as_f64().is_none_or(|float| {
                !number.is_f64()
                    || float.fract() != 0.0
                    || !(i64::MIN as f64..i64::MAX as f64).contains(&float)
            }),
            Value::Array(items) => items.iter().all(holds_no_whole_float_an_integer_holds),
            Value::Object(fields) => fields.values().all(holds_no_whole_float_an_integer_holds),
            Value::Null | Value::Bool(_) | Value::String(_) => true,
        }
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn whole_floats_become_the_same_integers_and_nothing_else_changes(value in json_value()) {
            let read = whole_numbers_as_integers(value.clone());
            prop_assert!(same_numbers(&value, &read), "{value} read as {read}");
            prop_assert!(holds_no_whole_float_an_integer_holds(&read), "{read}");
            prop_assert_eq!(whole_numbers_as_integers(read.clone()), read);
        }

        #[test]
        fn a_whole_number_field_reads_its_rounded_value_or_refuses_it(
            float in prop_oneof![any::<f64>(), powers_of_two()],
        ) {
            match whole_number(json!(float)) {
                Ok(whole) => prop_assert_eq!(i128::from(whole), float.round() as i128),
                Err(_) => prop_assert!(
                    !float.is_finite() || float.round().abs() >= i64::MAX as f64,
                    "{float} refused"
                ),
            }
        }

        #[test]
        fn any_answer_either_reads_or_fails_without_panicking(
            envelope in json_value(),
            value in json_value(),
            message in ".{0,40}",
            data in json_value(),
        ) {
            if let Ok(answer) = serde_json::from_value::<QueryResponse>(envelope) {
                let _ = read_answer::<Value>(READ, answer);
            }
            let success = || answer(json!({ "status": "success", "value": value }));
            prop_assert_eq!(
                read_answer::<Value>(READ, success()).unwrap(),
                whole_numbers_as_integers(value.clone())
            );
            let text = answer(json!({ "status": "success", "value": { "json": value.to_string() } }));
            prop_assert_eq!(
                read_answer::<Value>(READ_TEXT, text).unwrap(),
                serde_json::from_str::<Value>(&value.to_string()).unwrap()
            );
            let without_body = answer(json!({ "status": "success", "value": value }));
            if value.get("json").and_then(Value::as_str).is_none() {
                prop_assert!(read_answer::<Value>(READ_TEXT, without_body).is_err());
            }
            let failed = answer(json!({
                "status": "error",
                "errorMessage": message,
                "errorData": data,
            }));
            let expected_status = data
                .get("status")
                .and_then(Value::as_f64)
                .filter(|status| status.fract() == 0.0 && (0.0..=65_535.0).contains(status))
                .map(|status| status as u16);
            let error = read_answer::<Value>(READ, failed).unwrap_err();
            prop_assert_eq!(FunctionError::status_of(&error), expected_status);
            let reason = data.get("error").and_then(Value::as_str).unwrap_or(&message);
            prop_assert!(error.to_string().ends_with(reason), "{error}");
        }
    }

    fn answer(value: Value) -> QueryResponse {
        serde_json::from_value(value).unwrap()
    }
}
