use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use proptest::prelude::*;
use proptest::test_runner::{Config, RngSeed};
use serde_json::Value;

pub(crate) const GATE_SEED: u64 = 20_261_204;
pub(crate) const GATE_RUNS: u32 = 100;
const RANDOM_SEED: &str = "random";

static RUN_SEED: OnceLock<u64> = OnceLock::new();

pub(crate) fn fuzz_config() -> Config {
    let seed = *RUN_SEED.get_or_init(|| seed(std::env::var("FC_SEED").ok().as_deref()));
    eprintln!("FC_SEED={seed}");
    Config {
        cases: runs(std::env::var("FC_NUM_RUNS").ok().as_deref()),
        rng_seed: RngSeed::Fixed(seed),
        failure_persistence: None,
        ..Config::default()
    }
}

pub(crate) fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        any::<u64>().prop_map(Value::from),
        any::<f64>().prop_map(Value::from),
        (-1e7_f64..1e7).prop_map(|float| Value::from(float.trunc())),
        powers_of_two().prop_map(Value::from),
        ".{0,12}".prop_map(Value::from),
    ];
    leaf.prop_recursive(4, 64, 8, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..8).prop_map(Value::Array),
            prop::collection::vec((".{0,8}", inner), 0..8)
                .prop_map(|fields| Value::Object(fields.into_iter().collect())),
        ]
    })
}

pub(crate) fn powers_of_two() -> impl Strategy<Value = f64> {
    (any::<bool>(), 0_i32..80).prop_map(|(negative, exponent)| {
        let power = 2_f64.powi(exponent);
        if negative { -power } else { power }
    })
}

pub(crate) fn same_numbers(sent: &Value, read: &Value) -> bool {
    match (sent, read) {
        (Value::Number(sent), Value::Number(read)) => match (sent.as_f64(), read.as_i64()) {
            (Some(float), Some(whole)) if sent.is_f64() => {
                float.fract() == 0.0 && float as i128 == i128::from(whole)
            }
            _ => sent == read,
        },
        (Value::Array(sent), Value::Array(read)) => {
            sent.len() == read.len()
                && sent
                    .iter()
                    .zip(read)
                    .all(|(sent, read)| same_numbers(sent, read))
        }
        (Value::Object(sent), Value::Object(read)) => {
            sent.len() == read.len()
                && sent
                    .iter()
                    .all(|(key, sent)| read.get(key).is_some_and(|read| same_numbers(sent, read)))
        }
        (sent, read) => sent == read,
    }
}

fn runs(raw: Option<&str>) -> u32 {
    match raw {
        None | Some("") => GATE_RUNS,
        Some(raw) => raw
            .parse()
            .ok()
            .filter(|runs| *runs >= 1)
            .unwrap_or_else(|| panic!("FC_NUM_RUNS must be a positive integer, got {raw:?}")),
    }
}

fn seed(raw: Option<&str>) -> u64 {
    match raw {
        None | Some("") => GATE_SEED,
        Some(RANDOM_SEED) => random_seed(),
        Some(raw) => raw
            .parse::<u64>()
            .ok()
            .or_else(|| raw.parse::<i64>().ok().map(i64::cast_unsigned))
            .unwrap_or_else(|| {
                panic!("FC_SEED must be an integer or \"{RANDOM_SEED}\", got {raw:?}")
            }),
    }
}

fn random_seed() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    u64::try_from(nanos & u128::from(u64::MAX)).unwrap_or_default() ^ u64::from(std::process::id())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JS_SEED_POLICY: &str = include_str!("../../jest/fast-check-config.js");

    fn js_constant(name: &str) -> u64 {
        let line = JS_SEED_POLICY
            .lines()
            .find(|line| line.starts_with(&format!("const {name} = ")))
            .unwrap_or_else(|| panic!("jest/fast-check-config.js has no {name}"));
        line.trim_start_matches(&format!("const {name} = "))
            .trim_end_matches(';')
            .replace('_', "")
            .parse()
            .unwrap_or_else(|_| panic!("{name} in jest/fast-check-config.js is not a whole number"))
    }

    #[test]
    fn the_gate_seed_and_case_count_equal_the_jest_and_vitest_ones() {
        assert_eq!(GATE_SEED, js_constant("GATE_SEED"));
        assert_eq!(u64::from(GATE_RUNS), js_constant("GATE_RUNS"));
    }

    #[test]
    fn the_gate_runs_one_fixed_seed_and_case_count_so_a_rerun_checks_the_same_cases() {
        assert_eq!(runs(None), GATE_RUNS);
        assert_eq!(runs(Some("")), GATE_RUNS);
        assert_eq!(seed(None), GATE_SEED);
        assert_eq!(seed(Some("")), GATE_SEED);
    }

    #[test]
    fn reads_the_case_count_and_any_integer_seed_fast_check_takes() {
        assert_eq!(runs(Some("5000")), 5000);
        assert_eq!(seed(Some("42")), 42);
        assert_eq!(seed(Some("-1")), u64::MAX);
        assert_eq!(seed(Some(&u64::MAX.to_string())), u64::MAX);
    }

    #[test]
    #[should_panic(expected = "FC_NUM_RUNS must be a positive integer")]
    fn refuses_a_zero_case_count() {
        runs(Some("0"));
    }

    #[test]
    #[should_panic(expected = "FC_NUM_RUNS must be a positive integer")]
    fn refuses_a_case_count_that_is_not_a_number() {
        runs(Some("lots"));
    }

    #[test]
    #[should_panic(expected = "FC_SEED must be an integer")]
    fn refuses_a_seed_that_is_not_an_integer() {
        seed(Some("1.5"));
    }
}
