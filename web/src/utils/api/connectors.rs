use super::*;
use crate::utils::error::Result;
use meetcal_wire::envelope::NoArgs;
use serde::Deserialize;
use serde_json::json;

pub(super) const CONNECTOR_DESCRIBE: &str = "connectors:describe";
pub(super) const CONNECTOR_DECIDE: &str = "connectors:decide";
pub(super) const CONNECTORS_REVOKE: &str = "connectors:revoke";

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct Connector {
    pub name: String,
    pub redirect: String,
    pub days: f64,
}

pub(crate) async fn connector(request: &str) -> Result<Option<Connector>> {
    let args = json!({ "request": request });
    Ok(signed_in_call(Endpoint::Query, CONNECTOR_DESCRIBE, args).await??)
}

pub(crate) async fn decide_connector(request: &str, approve: bool) -> Result<Option<String>> {
    let args = json!({ "request": request, "approve": approve });
    Ok(signed_in_call(Endpoint::Mutation, CONNECTOR_DECIDE, args).await??)
}

pub(crate) async fn revoke_connectors() -> Result<u64> {
    Ok(signed_in_call(Endpoint::Mutation, CONNECTORS_REVOKE, NoArgs {}).await??)
}
