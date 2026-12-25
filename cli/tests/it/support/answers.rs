use serde_json::{Value, json};

use super::login::FAR_FUTURE;
use super::server::{FUNCTION_FAILED, OK, Reply, reply};

pub(crate) fn value(answer: Value) -> Reply {
    let body = json!({ "status": "success", "value": answer });
    reply(OK, None, body.to_string())
}

pub(crate) fn text(rows: Value) -> Reply {
    value(json!({ "json": rows.to_string() }))
}

pub(crate) fn failed(status: u16, error: &str) -> Reply {
    let body = json!({
        "status": "error",
        "errorMessage": "Server Error",
        "errorData": { "status": status, "error": error },
    });
    reply(FUNCTION_FAILED, None, body.to_string())
}

pub(crate) fn pass(pass: &str) -> Reply {
    pass_until(pass, FAR_FUTURE)
}

pub(crate) fn pass_until(pass: &str, rotates_at: i64) -> Reply {
    value(json!({ "pass": pass, "rotatesAt": rotates_at as f64 }))
}

pub(crate) fn refreshed(active: bool) -> Reply {
    value(json!({ "active": active }))
}
