use meetcal_wire::envelope::sent_or_null;
use serde::de::Error;
use serde::{Deserialize, Deserializer};

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct LeaderboardRow {
    pub(crate) name: String,
    pub(crate) date: String,
    pub(crate) meet: String,
    pub(crate) age: String,
    pub(crate) federation: String,
    pub(crate) body_weight: f64,
    pub(crate) snatch_best: f64,
    pub(crate) cj_best: f64,
    pub(crate) total: f64,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) sinclair: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub(crate) qpoints: Option<f64>,
    pub(crate) value: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LeaderboardAnswer {
    #[serde(deserialize_with = "listed_or_written_out")]
    pub(crate) rows: Vec<LeaderboardRow>,
    pub(crate) federations: Vec<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Rows {
    Listed(Vec<LeaderboardRow>),
    WrittenOut(String),
}

fn listed_or_written_out<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<LeaderboardRow>, D::Error> {
    match Rows::deserialize(deserializer)? {
        Rows::Listed(rows) => Ok(rows),
        Rows::WrittenOut(text) => serde_json::from_str(&text).map_err(D::Error::custom),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_that_are_neither_a_list_nor_a_lists_text_are_an_error() {
        for rows in ["null", "7", r#""""#, r#""{}""#, r#""[{}]""#] {
            let answer = format!(r#"{{"rows": {rows}, "federations": []}}"#);
            assert!(
                serde_json::from_str::<LeaderboardAnswer>(&answer).is_err(),
                "{rows}"
            );
        }
    }
}
