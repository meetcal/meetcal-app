use anyhow::{Error, Result};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::utils::backend::{FunctionError, PremiumAction, premium_action};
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

    fn argument(&self) -> &'static str {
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
}
