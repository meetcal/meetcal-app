use serde::Deserialize;

use crate::envelope::whole_number;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccessPass {
    pub pass: String,
    #[serde(deserialize_with = "whole_number")]
    pub rotates_at: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub struct Entitlement {
    pub active: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::{REFRESH_ENTITLEMENT, queries};
    use crate::testing::fixture;

    #[test]
    fn the_pass_and_the_entitlement_read_the_servers_answers() {
        let passes = fixture("accessPass:pass").read(queries::ACCESS_PASS);
        let passes: Vec<_> = passes.iter().map(|pass| pass.pass.as_str()).collect();
        assert_eq!(passes, ["fixture-pass"]);
        let refreshed: Vec<Entitlement> = fixture(REFRESH_ENTITLEMENT).read_values();
        assert!(!refreshed.is_empty() && refreshed.iter().all(|answer| answer.active));
    }
}
