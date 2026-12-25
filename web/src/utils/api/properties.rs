use super::*;
use meetcal_wire::testing::{fuzz_config, json_value, powers_of_two};
use proptest::prelude::*;
use serde_json::{Value, json};

fn answer(value: Value) -> QueryResponse {
    serde_json::from_str(&value.to_string()).unwrap()
}

proptest! {
    #![proptest_config(fuzz_config())]

    #[test]
    fn a_read_is_refused_for_its_pass_only_by_a_401_or_403(
        data in prop_oneof![
            json_value(),
            prop_oneof![
                Just(401.0),
                Just(403.0),
                any::<f64>(),
                (0.0_f64..70_000.0).prop_map(f64::trunc),
            ]
            .prop_map(|status| json!({ "status": status, "error": "refused" })),
        ],
    ) {
        let status = data.get("status").and_then(Value::as_f64);
        let failed = answer(json!({ "status": "error", "errorMessage": "refused", "errorData": data }));
        prop_assert_eq!(is_pass_refused(&failed), matches!(status, Some(401.0 | 403.0)));
    }

    #[test]
    fn a_pass_answer_is_granted_only_with_a_pass_and_a_whole_rotation(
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
                prop_assert!(!granted.pass.is_empty());
                prop_assert_eq!(i128::from(granted.rotates_at), rotates_at.round() as i128);
                prop_assert_eq!(granted.pass, pass);
            }
            (None, Err(_)) => prop_assert!(
                pass.is_empty() || !rotates_at.is_finite() || rotates_at.round().abs() >= i64::MAX as f64
            ),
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
        let carried = with_argument(&with_argument(&args, PASS_ARGUMENT, &pass), TAG_ARGUMENT, &tag);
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

}
