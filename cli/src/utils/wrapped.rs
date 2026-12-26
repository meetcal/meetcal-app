use anyhow::Result;

use crate::utils::access::Access;
use crate::utils::backend::{convex_url, default_access, queries, query_from};
use meetcal_wire::answers::{WrappedAnswer, WrappedRequest};
use meetcal_wire::names::fold;

pub(crate) async fn get_wrapped(name: &str, year: i32, picked_year: i32) -> Result<WrappedAnswer> {
    get_wrapped_from(&convex_url(), default_access(), name, year, picked_year).await
}

pub async fn get_wrapped_from(
    base_url: &str,
    access: &Access,
    name: &str,
    year: i32,
    picked_year: i32,
) -> Result<WrappedAnswer> {
    let args = WrappedRequest::new(name, year, Some(picked_year));
    query_from(base_url, access, queries::WRAPPED, &args).await
}

pub(crate) fn unscored(name: &str, year: i32, answer: WrappedAnswer) -> anyhow::Error {
    match answer {
        WrappedAnswer::TooManyResults { name: athlete } => anyhow::anyhow!(
            "\"{athlete}\" has more results in {year} than one Wrapped scores, so the {year} \
             stats would be incomplete. `meetcal progress \"{athlete}\" --since {year}` lists \
             every result."
        ),
        WrappedAnswer::Ambiguous { names, truncated } => {
            let more = if truncated { ", and more" } else { "" };
            anyhow::anyhow!(
                "\"{name}\" matches several athletes: {}{more}. Use one exact name.",
                names.join(", ")
            )
        }
        WrappedAnswer::Narrow => anyhow::anyhow!(
            "\"{name}\" matches too many athletes to look at; type more of the name"
        ),
        WrappedAnswer::Athlete { .. } | WrappedAnswer::NoResults { .. } => {
            anyhow::anyhow!("No results found for \"{name}\" in {year}")
        }
    }
}

pub(crate) fn other_names(name: &str, suggestions: Vec<String>) -> Vec<String> {
    let typed = fold(name);
    suggestions
        .into_iter()
        .filter(|suggestion| fold(suggestion) != typed)
        .collect()
}
