use super::*;
use crate::utils::error::Result;
use meetcal_wire::envelope::{FunctionError, NoArgs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

pub(super) const MEET_SUBMISSION_UPLOAD_URL: &str = "meetSubmissions:generateUploadUrl";
pub(super) const MEET_SUBMISSION_SUBMIT: &str = "meetSubmissions:submit";

pub(crate) const UPLOAD_SILENCE_LIMIT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MeetSubmissionFile {
    pub storage_id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MeetSubmission {
    pub meet_name: String,
    pub start_date: String,
    pub end_date: Option<String>,
    pub contact_email: Option<String>,
    pub files: Vec<MeetSubmissionFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UploadTarget {
    upload_url: String,
}

#[derive(Deserialize)]
pub(super) struct SubmissionAnswer {
    submitted: bool,
}

pub(crate) async fn meet_submission_upload_url() -> Result<String> {
    let answer = signed_in_call(Endpoint::Mutation, MEET_SUBMISSION_UPLOAD_URL, NoArgs {}).await?;
    upload_url(answer)
}

pub(super) fn upload_url(answer: Result<UploadTarget, FunctionError>) -> Result<String> {
    let UploadTarget { upload_url } = answer.map_err(over_the_daily_limit)?;
    if upload_url.starts_with("https://") {
        Ok(upload_url)
    } else {
        Err(user_error(
            MEET_SUBMISSION_UPLOAD_URL,
            UNREADABLE_MESSAGE,
            "the upload URL is not https",
        ))
    }
}

pub(crate) async fn upload_meet_submission_file(
    upload_url: &str,
    content_type: &str,
    bytes: Vec<u8>,
) -> Result<String> {
    let reply = crate::utils::http::upload(crate::utils::http::Upload {
        url: upload_url,
        body: &bytes,
        content_type,
        silence_limit: UPLOAD_SILENCE_LIMIT,
    })
    .await
    .map_err(|failure| transport_error("file upload", &failure))?;
    if !(200..300).contains(&reply.status) {
        return Err(user_error(
            "file upload",
            &format!("MeetCal couldn't store the file (HTTP {})", reply.status),
            reply.status,
        ));
    }
    read_storage_id(reply.body.as_bytes())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum MeetSubmissionOutcome {
    Submitted,
    FilesAlreadySubmitted { server_said: String },
    FilesNotUploaded { server_said: String },
    Refused { server_said: String },
}

pub(super) const FILE_ALREADY_SUBMITTED_CODE: &str = "already_submitted";
pub(super) const FILE_NOT_UPLOADED_CODE: &str = "not_uploaded";

pub(crate) async fn submit_meet(submission: &MeetSubmission) -> Result<MeetSubmissionOutcome> {
    let answer = signed_in_call(Endpoint::Mutation, MEET_SUBMISSION_SUBMIT, submission).await?;
    submission_outcome(answer)
}

pub(super) const REFUSAL_STATUSES: [u16; 3] = [400, 413, 429];

pub(super) fn submission_outcome(
    answer: Result<SubmissionAnswer, FunctionError>,
) -> Result<MeetSubmissionOutcome> {
    match answer {
        Ok(SubmissionAnswer { submitted: true }) => Ok(MeetSubmissionOutcome::Submitted),
        Ok(SubmissionAnswer { submitted: false }) => Err(user_error(
            MEET_SUBMISSION_SUBMIT,
            UNREADABLE_MESSAGE,
            "not submitted",
        )),
        Err(error) if error.code.as_deref() == Some(FILE_ALREADY_SUBMITTED_CODE) => {
            Ok(MeetSubmissionOutcome::FilesAlreadySubmitted {
                server_said: error.sentence(),
            })
        }
        Err(error) if error.code.as_deref() == Some(FILE_NOT_UPLOADED_CODE) => {
            Ok(MeetSubmissionOutcome::FilesNotUploaded {
                server_said: error.sentence(),
            })
        }
        Err(error)
            if error
                .status
                .is_some_and(|status| REFUSAL_STATUSES.contains(&status)) =>
        {
            Ok(MeetSubmissionOutcome::Refused {
                server_said: over_the_daily_limit(error).to_string(),
            })
        }
        Err(error) => Err(error.into()),
    }
}

pub(super) fn read_storage_id(body: &[u8]) -> Result<String> {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|value| value.get("storageId")?.as_str().map(str::to_owned))
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            user_error(
                "file upload",
                UNREADABLE_MESSAGE,
                String::from_utf8_lossy(body),
            )
        })
}
