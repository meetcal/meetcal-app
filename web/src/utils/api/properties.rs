use super::*;
use crate::fuzz_config::{fuzz_config, json_value, powers_of_two, same_numbers};
use crate::utils::text::capitalize_first;
use proptest::prelude::*;
use serde_json::{Value, json};
use std::rc::Rc;

const READ: Query = Query::value("properties:read");
const READ_TEXT: Query = Query::tagged("properties:readText");

fn answer(value: Value) -> QueryResponse {
    serde_json::from_str(&value.to_string()).unwrap()
}

fn raw(value: &Value) -> Box<RawValue> {
    RawValue::from_string(value.to_string()).unwrap()
}

fn status_in(data: &Value) -> Option<u16> {
    data.get("status")
        .and_then(Value::as_f64)
        .filter(|status| status.fract() == 0.0 && (0.0..=65_535.0).contains(status))
        .map(|status| status as u16)
}

fn kept(etag: &str, json: &str) -> KeptAnswer {
    KeptAnswer {
        etag: etag.to_owned(),
        json: Rc::from(json),
    }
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
    fn a_value_answer_reads_its_numbers_whole_and_a_text_answer_reads_its_text(value in json_value()) {
        let sent = serde_json::from_str::<Value>(&value.to_string()).unwrap();
        prop_assert_eq!(
            read_body::<Value>(READ, &raw(&value)).unwrap(),
            whole_numbers_as_integers(sent.clone())
        );
        let text = json!({ "etag": "\"tag\"", "json": value.to_string() });
        prop_assert_eq!(read_body::<Value>(READ_TEXT, &raw(&text)).unwrap(), sent.clone());
        if value.get("json").and_then(Value::as_str).is_none() {
            prop_assert!(read_body::<Value>(READ_TEXT, &raw(&value)).is_err());
        }
        let success = answer(json!({ "status": "success", "value": value }));
        prop_assert!(function_error_status(&success).is_none());
        prop_assert_eq!(answered::<Value>("test:value", success).unwrap().unwrap(), whole_numbers_as_integers(sent));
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
        let failed = answer(json!({ "status": "error", "errorMessage": message, "errorData": data }));
        let status = status_in(&data);
        prop_assert_eq!(function_error_status(&failed), status);
        prop_assert_eq!(is_pass_refused(&failed), matches!(status, Some(401 | 403)));
        let reason = data
            .get("error")
            .and_then(Value::as_str)
            .map_or_else(|| format!("MeetCal could not answer: {message}"), str::to_owned);
        let error = answer_value(failed).unwrap_err().to_string();
        prop_assert_eq!(error, capitalize_first(&reason));
    }

    #[test]
    fn a_pass_answer_is_granted_only_with_a_pass_and_a_finite_rotation(
        pass in ".{0,16}",
        rotates_at in prop_oneof![any::<f64>(), powers_of_two()],
        status in prop::option::of(prop::sample::select(vec![400_u16, 401, 403, 404, 500])),
    ) {
        let response = match status {
            Some(status) => answer(json!({
                "status": "error",
                "errorMessage": "refused",
                "errorData": { "status": status, "error": "refused" },
            })),
            None => answer(json!({
                "status": "success",
                "value": { "pass": pass, "rotatesAt": rotates_at },
            })),
        };
        match (status, read_pass_answer(response)) {
            (Some(401), Ok(PassAnswer::SignedOut)) | (Some(403), Ok(PassAnswer::SubscriptionRequired)) => {}
            (Some(_), Err(_)) => {}
            (None, Ok(PassAnswer::Granted(granted))) => {
                prop_assert!(!granted.pass.is_empty() && granted.rotates_at.is_finite());
                prop_assert_eq!(granted.pass, pass);
            }
            (None, Err(_)) => prop_assert!(pass.is_empty() || !rotates_at.is_finite()),
            (status, read) => {
                return Err(TestCaseError::fail(format!("{status:?} read as {read:?}")));
            }
        }
    }

    #[test]
    fn an_answer_is_kept_under_its_own_arguments_whatever_pass_tag_or_order_it_came_with(
        fields in prop::collection::btree_map("[a-z]{1,8}", json_value(), 0..6),
        pass in ".{0,12}",
        tag in ".{0,12}",
    ) {
        let args = Value::Object(fields.clone().into_iter().collect());
        let key = answer_key("results:search", &args);
        let carried = with_argument(&with_argument(&args, PASS_ARGUMENT, &pass), IF_NONE_MATCH_ARGUMENT, &tag);
        prop_assert_eq!(answer_key("results:search", &carried), key.clone());
        let reversed = Value::Object(fields.into_iter().rev().collect());
        prop_assert_eq!(answer_key("results:search", &reversed), key.clone());
        let mut with_null = args.clone();
        if let Some(object) = with_null.as_object_mut() {
            object.entry("unsetArgument").or_insert(Value::Null);
        }
        prop_assert_eq!(answer_key("results:search", &with_null), key.clone());
        prop_assert_ne!(answer_key("results:byMeet", &args), key);
    }

    #[test]
    fn a_revalidated_answer_reads_its_new_text_or_the_kept_one_its_tag_still_names(
        etag in prop::option::of("[a-z0-9]{0,6}"),
        json in prop::option::of(".{0,12}"),
        kept_answer in prop::option::of(("[a-z0-9]{0,6}", ".{0,12}")),
    ) {
        let answer = TextAnswer { etag: etag.clone(), json: json.clone() };
        let kept_answer = kept_answer.map(|(etag, json)| kept(&etag, &json));
        let read = text_of(READ_TEXT, answer, kept_answer.clone());
        match (&json, &etag, &kept_answer) {
            (Some(json), _, _) => {
                let (text, fresh) = read.unwrap();
                prop_assert_eq!(&*text, json.as_str());
                prop_assert_eq!(fresh.map(|fresh| fresh.etag), etag);
            }
            (None, Some(etag), Some(kept)) if *etag == kept.etag => {
                let (text, fresh) = read.unwrap();
                prop_assert_eq!(text, Rc::clone(&kept.json));
                prop_assert!(fresh.is_none());
            }
            (None, _, _) => prop_assert!(read.is_err()),
        }
    }
}
