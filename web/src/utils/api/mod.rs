mod age_groups;
mod catalog;
mod clubs;
mod connectors;
mod device_login;
mod kept_answers;
mod meet_submissions;
mod pass;
#[cfg(test)]
mod properties;
mod schedule_answers;
mod schedule_builder;
#[cfg(test)]
mod tests;
mod transport;
#[cfg(test)]
pub(crate) mod wire;

pub(crate) use age_groups::*;
pub(crate) use catalog::*;
pub(crate) use clubs::*;
pub(crate) use connectors::*;
pub(crate) use device_login::*;
pub(crate) use kept_answers::*;
pub(crate) use meet_submissions::*;
pub use pass::forget_kept_for_user;
pub(crate) use pass::*;
pub(crate) use schedule_answers::*;
pub(crate) use schedule_builder::*;
pub(crate) use transport::*;

pub(crate) use meetcal_wire::query::actions;

use crate::utils::error::Result;
use meetcal_wire::envelope::{NoArgs, TAG_ARGUMENT, TextAnswer};
use meetcal_wire::query::{ANSWER_WITHOUT_ITS_BODY, Body, PremiumAction, Query};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::value::RawValue;

fn read_response<T: DeserializeOwned>(query: Query<T>, response: QueryResponse) -> Result<T> {
    read_body(query, &response.value()?)
}

pub(crate) fn read_body<T: DeserializeOwned>(query: Query<T>, value: &RawValue) -> Result<T> {
    query
        .read(value)
        .map_err(|error| user_error(query.function, UNREADABLE_MESSAGE, error))
}

pub(crate) async fn query_with<T, A>(query: Query<T>, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    let args = args_of(query.function, args)?;
    let premium = carries_pass(query.function, &args);
    let key = (query.body == Body::Revalidated).then(|| answer_key(query.function, &args));
    let kept = match &key {
        Some(key) => recalled_answer(key).await,
        None => None,
    };
    let sent = match &kept {
        Some(kept) => with_argument(&args, TAG_ARGUMENT, &kept.etag),
        None => args,
    };
    let response = if premium {
        send_with_pass(Endpoint::Query, query.function, &sent, REQUEST_TIMEOUT).await?
    } else {
        post(Endpoint::Query, query.function, &sent, None).await?
    };
    let Some(key) = key else {
        return read_response(query, response);
    };
    let unreadable =
        |error: &dyn std::fmt::Display| user_error(query.function, UNREADABLE_MESSAGE, error);
    let value = response.value()?;
    let answer =
        serde_json::from_str::<TextAnswer>(value.get()).map_err(|error| unreadable(&error))?;
    drop(value);
    let (text, fresh) =
        text_of(answer, kept).ok_or_else(|| unreadable(&ANSWER_WITHOUT_ITS_BODY))?;
    let read = serde_json::from_str(&text).map_err(|error| unreadable(&error))?;
    if let Some(fresh) = fresh {
        keep_answer(key, fresh, premium);
    }
    Ok(read)
}

pub(crate) async fn premium_action<T, A>(action: PremiumAction<T>, args: &A) -> Result<T>
where
    T: DeserializeOwned,
    A: Serialize + ?Sized,
{
    let function = action.function;
    let args = args_of(function, args)?;
    let response = send_with_pass(Endpoint::Action, function, &args, action.answer_within).await?;
    Ok(answered(function, response)??)
}

pub(crate) async fn query<T: DeserializeOwned>(query: Query<T>) -> Result<T> {
    query_with(query, &NoArgs {}).await
}
