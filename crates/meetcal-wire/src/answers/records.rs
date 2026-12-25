use serde::Deserialize;

use crate::envelope::sent_or_null;
use crate::format::{MonthStyle, us_date};
use crate::weight_class::ClassLabel;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Record {
    pub age_category: String,
    pub gender: String,
    pub weight_class: ClassLabel,
    pub record_type: String,
    #[serde(flatten)]
    pub lifts: RecordLifts,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct WsoRecord {
    pub age_category: String,
    pub gender: String,
    pub weight_class: ClassLabel,
    #[serde(flatten)]
    pub lifts: RecordLifts,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct RecordLifts {
    #[serde(deserialize_with = "sent_or_null")]
    pub snatch_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub cj_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub total_record: Option<f64>,
    #[serde(deserialize_with = "sent_or_null")]
    pub snatch_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    pub cj_by: Option<RecordHolder>,
    #[serde(deserialize_with = "sent_or_null")]
    pub total_by: Option<RecordHolder>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct RecordHolder {
    pub name: String,
    #[serde(deserialize_with = "sent_or_null")]
    pub date: Option<String>,
    #[serde(deserialize_with = "sent_or_null")]
    pub location: Option<String>,
}

impl RecordHolder {
    pub fn detail(&self, months: MonthStyle) -> Option<String> {
        let date = self.date.as_deref().map(|date| us_date(date, months));
        let parts = [date, self.location.clone()]
            .into_iter()
            .flatten()
            .filter(|part| !part.trim().is_empty())
            .collect::<Vec<_>>();
        (!parts.is_empty()).then(|| parts.join(" · "))
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct AdaptiveRecord {
    pub weight_class: ClassLabel,
    pub snatch: f64,
    pub cj: f64,
    pub total: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct RecordCategory {
    pub record_type: String,
    pub gender: String,
    pub age_category: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::queries;
    use crate::testing::fixture;

    fn holder(date: Option<&str>, location: Option<&str>) -> RecordHolder {
        RecordHolder {
            name: "Ada Lift".to_owned(),
            date: date.map(str::to_owned),
            location: location.map(str::to_owned),
        }
    }

    #[test]
    fn a_holders_detail_joins_the_date_and_place_it_has() {
        for (date, location, long, short) in [
            (
                Some("2025-06-01"),
                Some("Columbus, OH"),
                Some("June 1, 2025 · Columbus, OH"),
                Some("Jun 1, 2025 · Columbus, OH"),
            ),
            (
                Some("2025-06-01"),
                None,
                Some("June 1, 2025"),
                Some("Jun 1, 2025"),
            ),
            (
                None,
                Some("Columbus, OH"),
                Some("Columbus, OH"),
                Some("Columbus, OH"),
            ),
            (Some(""), Some(" "), None, None),
            (None, None, None, None),
        ] {
            let holder = holder(date, location);
            assert_eq!(holder.detail(MonthStyle::Long).as_deref(), long);
            assert_eq!(holder.detail(MonthStyle::Short).as_deref(), short);
        }
    }

    #[test]
    fn every_kind_of_record_reads_the_servers_answers() {
        let records = fixture("reference:records").read(queries::RECORDS);
        let totals: Vec<_> = records
            .iter()
            .flatten()
            .map(|record| (record.lifts.snatch_by.is_some(), record.lifts.total_record))
            .collect();
        assert_eq!(
            totals,
            [
                (true, Some(250.0)),
                (false, Some(260.0)),
                (false, Some(353.0)),
                (false, Some(366.0)),
                (false, Some(355.0))
            ]
        );
        let wso = fixture("reference:wsoRecords").read(queries::WSO_RECORDS);
        let lifts: Vec<_> = wso
            .iter()
            .flatten()
            .map(|record| (record.lifts.cj_record, record.lifts.total_by.is_some()))
            .collect();
        assert_eq!(
            lifts,
            [
                (Some(118.0), true),
                (None, false),
                (Some(155.0), false),
                (Some(160.0), false)
            ]
        );
        let adaptive = fixture("reference:adaptiveRecords").read(queries::ADAPTIVE_RECORDS);
        let totals: Vec<_> = adaptive.iter().flatten().map(|row| row.total).collect();
        assert_eq!(totals, [200.0]);
    }

    #[test]
    fn a_record_without_a_lift_or_a_holder_it_should_name_is_unreadable() {
        let sent = r#"{"age_category":"Senior","gender":"Men","weight_class":"+110kg","record_type":"USAW","snatch_record":180,"cj_record":null,"total_record":400,"snatch_by":null,"cj_by":null,"total_by":null}"#;
        let record: Record = serde_json::from_str(sent).unwrap();
        assert_eq!(&*record.weight_class, "110+kg");
        assert_eq!(record.lifts.cj_record, None);
        for lost in [r#""cj_record":null,"#, r#""snatch_by":null,"#] {
            assert!(serde_json::from_str::<Record>(&sent.replace(lost, "")).is_err());
        }
    }
}
