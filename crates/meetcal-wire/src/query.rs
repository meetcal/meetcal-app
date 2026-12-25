use std::marker::PhantomData;
use std::time::Duration;

use serde::de::{Deserialize, DeserializeOwned, Deserializer, Error};
use serde_json::Value;

use crate::envelope::{TextAnswer, read_value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Body {
    Value,
    JsonText,
    Revalidated,
}

pub struct Query<A> {
    pub function: &'static str,
    pub body: Body,
    answer: PhantomData<fn() -> A>,
}

impl<A> Clone for Query<A> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<A> Copy for Query<A> {}

impl<A> Query<A> {
    const fn new(function: &'static str, body: Body) -> Self {
        Self {
            function,
            body,
            answer: PhantomData,
        }
    }

    pub const fn value(function: &'static str) -> Self {
        Self::new(function, Body::Value)
    }

    pub const fn text(function: &'static str) -> Self {
        Self::new(function, Body::JsonText)
    }

    pub const fn revalidated(function: &'static str) -> Self {
        Self::new(function, Body::Revalidated)
    }

    #[cfg(any(test, feature = "testing"))]
    pub const fn reading<B>(self) -> Query<B> {
        Query::new(self.function, self.body)
    }
}

pub const ANSWER_WITHOUT_ITS_BODY: &str = "the answer has no json body";

impl<A: DeserializeOwned> Query<A> {
    pub fn read<'de, D>(&self, sent: D) -> serde_json::Result<A>
    where
        D: Deserializer<'de, Error = serde_json::Error>,
    {
        match self.body {
            Body::Value => read_value(Value::deserialize(sent)?),
            Body::JsonText | Body::Revalidated => {
                let text = TextAnswer::deserialize(sent)?
                    .json
                    .ok_or_else(|| serde_json::Error::custom(ANSWER_WITHOUT_ITS_BODY))?;
                serde_json::from_str(&text)
            }
        }
    }
}

pub struct PremiumAction<A> {
    pub function: &'static str,
    pub answer_within: Duration,
    answer: PhantomData<fn() -> A>,
}

impl<A> Clone for PremiumAction<A> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<A> Copy for PremiumAction<A> {}

impl<A> PremiumAction<A> {
    pub const fn answering_within(function: &'static str, answer_within: Duration) -> Self {
        Self {
            function,
            answer_within,
            answer: PhantomData,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    pub const fn reading<B>(self) -> PremiumAction<B> {
        PremiumAction::answering_within(self.function, self.answer_within)
    }
}

macro_rules! queries {
    ($($body:ident $name:ident: $answer:ty = $function:literal,)+) => {
        pub mod queries {
            use super::{Body, Query};
            use crate::answers::*;

            $(pub const $name: Query<$answer> = Query::$body($function);)+

            pub const ALL: &[(&str, Body)] = &[$(($name.function, $name.body)),+];
        }

        #[cfg(test)]
        mod every_shared_query {
            use crate::testing::fixture;

            #[test]
            fn reads_the_servers_answers() {
                $(assert!(!fixture($function).read(super::queries::$name).is_empty(), $function);)+
            }
        }
    };
}

queries! {
    revalidated UPCOMING_MEETS: Vec<Meet> = "meets:list",
    revalidated COMPLETED_MEETS: Vec<Meet> = "meets:completed",
    revalidated MEET_SCHEDULE: Vec<ScheduleRow> = "meets:schedule",
    revalidated MEET_ATHLETES: Vec<Athlete> = "meets:athletes",
    revalidated MEET_RESULTS: Vec<LiftingResult> = "results:byMeet",
    value SEARCH: AthleteSearchResponse = "results:search",
    value ATHLETE: AthleteAnswer = "results:athlete",
    value WRAPPED: WrappedAnswer = "results:wrapped",
    revalidated RECORDS: Vec<Record> = "reference:records",
    revalidated RECORD_CATEGORIES: Vec<RecordCategory> = "reference:recordCategories",
    revalidated WSO_RECORDS: Vec<WsoRecord> = "reference:wsoRecords",
    revalidated ADAPTIVE_RECORDS: Vec<AdaptiveRecord> = "reference:adaptiveRecords",
    revalidated STANDARDS: Vec<Standard> = "reference:standards",
    revalidated QUALIFYING_TOTALS: Vec<QualifyingTotal> = "reference:qualifyingTotals",
    revalidated QUALIFYING_TOTAL_CATEGORIES: Vec<QualifyingTotalCategory> = "reference:qualifyingTotalCategories",
    revalidated INTL_RANKINGS: Vec<IntlRanking> = "reference:intlRankings",
    revalidated NATIONAL_RANKINGS: Vec<NationalRanking> = "reference:nationalRankings",
    revalidated NATIONAL_RANKINGS_BY_YEAR: Vec<RankingInAYear> = "reference:nationalRankingsByYear",
    revalidated WSO_LIST: Vec<String> = "reference:wsoList",
    value REGISTRATION_WSOS: Vec<String> = "reference:registrationWsos",
    revalidated CLUBS: Vec<String> = "reference:clubs",
    value CLUB_MEET_STATS: MeetStats = "reference:clubMeetStats",
    value WSO_MEET_STATS: WsoMeetStats = "reference:wsoMeetStats",
    value ACCESS_PASS: AccessPass = "accessPass:pass",
}

pub mod actions {
    use super::{Duration, PremiumAction};
    use crate::answers::EliteAnswer;

    pub const WSO_ELITE: PremiumAction<EliteAnswer> =
        PremiumAction::answering_within("results:wsoElite", Duration::from_secs(120));
}

pub const REFRESH_ENTITLEMENT: &str = "entitlements:refresh";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fuzz_config, json_value, same_numbers, takes_a_tag};
    use proptest::prelude::*;
    use serde_json::json;

    const READ: Query<Value> = Query::value("properties:read");
    const READ_TEXT: Query<Value> = Query::text("properties:readText");

    #[test]
    fn only_a_query_whose_convex_function_takes_a_tag_is_revalidated() {
        for (function, body) in queries::ALL {
            assert_eq!(
                *body == Body::Revalidated,
                takes_a_tag(function),
                "{function}"
            );
        }
    }

    #[test]
    fn a_text_answer_without_its_body_is_an_error() {
        for query in [Query::<Vec<u32>>::text("a:b"), Query::revalidated("a:b")] {
            assert_eq!(query.read(json!({"json": "[1,2]"})).unwrap(), [1, 2]);
            assert_eq!(
                query
                    .read(json!({"etag": "\"x\""}))
                    .unwrap_err()
                    .to_string(),
                ANSWER_WITHOUT_ITS_BODY
            );
        }
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_value_answer_is_the_body_and_a_text_answer_carries_it(value in json_value()) {
            prop_assert!(same_numbers(&value, &READ.read(value.clone()).unwrap()));
            let text = json!({ "json": value.to_string() });
            prop_assert_eq!(
                READ_TEXT.read(text).unwrap(),
                serde_json::from_str::<Value>(&value.to_string()).unwrap()
            );
            if value.get("json").and_then(Value::as_str).is_none() {
                prop_assert!(READ_TEXT.read(value).is_err());
            }
        }
    }
}
