use anyhow::{Error, Result};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::types::group::{GroupYear, GroupYears};
use crate::utils::backend::{FunctionError, PremiumAction, functions, premium_action};
use crate::utils::filters::year_range;
use crate::utils::names::{NameKind, not_found};
use crate::utils::progress::Progress;

const NOBODY_ENTERED_STATUS: u16 = 404;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Group<'a> {
    Club(&'a str),
    Wso(&'a str),
}

impl Group<'_> {
    pub(crate) fn name(&self) -> &str {
        match self {
            Group::Club(name) | Group::Wso(name) => name,
        }
    }

    pub(crate) fn label(&self) -> &'static str {
        match self {
            Group::Club(_) => "Club",
            Group::Wso(_) => "WSO",
        }
    }

    pub(crate) fn described(&self) -> String {
        match self {
            Group::Club(name) => format!("club \"{name}\""),
            Group::Wso(name) => format!("WSO \"{name}\""),
        }
    }

    pub(crate) fn argument(&self) -> &'static str {
        match self {
            Group::Club(_) => "club",
            Group::Wso(_) => "wso",
        }
    }

    fn name_kind(&self) -> NameKind {
        match self {
            Group::Club(_) => NameKind::Club,
            Group::Wso(_) => NameKind::Wso,
        }
    }

    async fn explained(&self, error: Error) -> Error {
        if FunctionError::status_of(&error) != Some(NOBODY_ENTERED_STATUS) {
            return error;
        }
        let message = format!("No meet registrations found for {}", self.described());
        not_found(self.name_kind(), self.name(), message).await
    }

    pub(crate) async fn ask<T: DeserializeOwned>(
        &self,
        action: PremiumAction,
        mut fields: Map<String, Value>,
        doing: &'static str,
    ) -> Result<T> {
        fields.insert(self.argument().into(), self.name().into());
        let mut progress = Progress::new(doing);
        progress.update("");
        let answer = premium_action(action, &Value::Object(fields)).await;
        drop(progress);
        match answer {
            Ok(answer) => Ok(answer),
            Err(error) => Err(self.explained(error).await),
        }
    }
}

pub(crate) async fn years(group: Group<'_>, first: i32, last: i32) -> Result<Vec<GroupYear>> {
    let mut fields = Map::new();
    fields.insert("from".into(), Value::String(year_range(first).0));
    fields.insert("to".into(), Value::String(year_range(last).1));
    let answer: GroupYears = group
        .ask(
            functions::GROUP_YEARS,
            fields,
            "Reading the group's results on MeetCal",
        )
        .await?;
    Ok(answer.years)
}

pub(crate) fn year_of(years: &[GroupYear], year: i32) -> Option<&GroupYear> {
    let label = format!("{year:04}");
    years.iter().find(|answered| answered.year == label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clubs_and_wsos_differ_only_in_their_words() {
        let (club, wso) = (Group::Club("Test Barbell"), Group::Wso("Carolina"));
        assert_eq!((club.label(), wso.label()), ("Club", "WSO"));
        assert_eq!((club.argument(), wso.argument()), ("club", "wso"));
        assert_eq!(club.described(), "club \"Test Barbell\"");
        assert_eq!(wso.described(), "WSO \"Carolina\"");
    }

    fn year(label: &str, athletes: usize) -> GroupYear {
        GroupYear {
            year: label.to_string(),
            athletes,
            ..GroupYear::default()
        }
    }

    #[test]
    fn a_year_is_found_by_its_four_digits() {
        let years = [year("2025", 1), year("2026", 2)];
        assert_eq!(year_of(&years, 2026).map(|found| found.athletes), Some(2));
        assert_eq!(year_of(&years, 2024), None);
    }
}
