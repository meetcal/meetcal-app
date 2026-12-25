use anyhow::{Context, Result, anyhow};
use meetcal_wire::envelope::{Response, read_value};
use serde::de::DeserializeOwned;
use serde_json::Value;

pub(super) type FunctionAnswer = Response<Value>;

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

pub(super) fn answer_value(function: &str, answer: FunctionAnswer) -> Result<Value> {
    answer.value().map_err(|error| {
        anyhow!(FunctionError {
            function: function.to_owned(),
            status: error.status,
            reason: error.reason().to_owned(),
        })
    })
}

pub(super) fn read_function_value<T: DeserializeOwned>(function: &str, value: Value) -> Result<T> {
    read_value(value).with_context(|| format!("Unexpected answer from MeetCal {function}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn failed(data: &Value) -> anyhow::Error {
        let answer = serde_json::from_value(json!({
            "status": "error", "errorMessage": "Server Error", "errorData": data,
        }));
        answer_value("reference:nationalRankingsByYear", answer.unwrap()).unwrap_err()
    }

    #[test]
    fn a_function_error_names_its_function_and_reason_and_carries_its_status() {
        let refused = failed(&json!({"status": 400, "error": "year must be a four-digit year"}));
        assert_eq!(
            refused.to_string(),
            "MeetCal could not answer reference:nationalRankingsByYear: year must be a four-digit year"
        );
        assert_eq!(FunctionError::status_of(&refused), Some(400));
        assert_eq!(
            FunctionError::status_of(&refused.context("reading the year")),
            Some(400)
        );
        let silent = failed(&Value::Null);
        assert_eq!(
            silent.to_string(),
            "MeetCal could not answer reference:nationalRankingsByYear: Server Error"
        );
        assert_eq!(FunctionError::status_of(&silent), None);
        assert_eq!(
            FunctionError::status_of(&anyhow!("not a function error")),
            None
        );
    }

    #[test]
    fn an_answer_of_another_shape_names_the_function_it_came_from() {
        let error = read_function_value::<Vec<u32>>("deviceLogin:start", json!({})).unwrap_err();
        assert_eq!(
            error.to_string(),
            "Unexpected answer from MeetCal deviceLogin:start"
        );
    }
}
