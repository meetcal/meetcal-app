use wasm_bindgen::JsValue;

pub(crate) fn error_message(error: &JsValue, fallback: impl FnOnce() -> String) -> String {
    js_sys::Reflect::get(error, &JsValue::from_str("message"))
        .ok()
        .and_then(|message| message.as_string())
        .or_else(|| error.as_string())
        .unwrap_or_else(fallback)
}
