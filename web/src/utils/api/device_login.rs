use super::*;
use crate::utils::error::Result;
use meetcal_wire::envelope::{FunctionError, NoArgs};
use serde::{Deserialize, Serialize};

pub(super) const DEVICE_LOGIN_DESCRIBE: &str = "deviceLogin:describe";
pub(super) const DEVICE_LOGIN_APPROVE: &str = "deviceLogin:approve";
pub(super) const DEVICE_LOGIN_DENY: &str = "deviceLogin:deny";

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingDeviceLogin {
    pub device_name: String,
    pub created_at: f64,
    pub expires_at: f64,
}

pub(super) const REVOKE_ALL_CLI: &str = "apiTokens:revokeAllCli";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DeviceLoginOutcome {
    Done,
    Gone,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeviceLoginArgs<'a> {
    pub(super) user_code: &'a str,
}

#[derive(Deserialize)]
pub(super) struct Decided {
    ok: bool,
}

#[derive(Debug, Deserialize)]
pub(super) struct Revoked {
    pub(super) ended: u64,
}

pub(crate) async fn describe_device_login(user_code: &str) -> Result<Option<PendingDeviceLogin>> {
    let args = DeviceLoginArgs { user_code };
    Ok(signed_in_call(Endpoint::Query, DEVICE_LOGIN_DESCRIBE, args).await??)
}

pub(crate) async fn approve_device_login(user_code: &str) -> Result<DeviceLoginOutcome> {
    decide_device_login(DEVICE_LOGIN_APPROVE, user_code).await
}

pub(crate) async fn deny_device_login(user_code: &str) -> Result<DeviceLoginOutcome> {
    decide_device_login(DEVICE_LOGIN_DENY, user_code).await
}

async fn decide_device_login(
    function: &'static str,
    user_code: &str,
) -> Result<DeviceLoginOutcome> {
    let args = DeviceLoginArgs { user_code };
    let answer = signed_in_call(Endpoint::Mutation, function, args).await?;
    device_login_outcome(function, answer)
}

pub(super) fn device_login_outcome(
    function: &str,
    answer: Result<Decided, FunctionError>,
) -> Result<DeviceLoginOutcome> {
    match answer {
        Ok(Decided { ok: true }) => Ok(DeviceLoginOutcome::Done),
        Ok(Decided { ok: false }) => Err(user_error(function, UNREADABLE_MESSAGE, "not ok")),
        Err(error) if error.status == Some(404) => Ok(DeviceLoginOutcome::Gone),
        Err(error) => Err(error.into()),
    }
}

pub(crate) async fn revoke_all_cli_logins() -> Result<u64> {
    let revoked: Revoked = signed_in_call(Endpoint::Mutation, REVOKE_ALL_CLI, NoArgs {}).await??;
    Ok(revoked.ended)
}
