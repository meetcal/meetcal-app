use std::path::{Path, PathBuf};

use meetcal::utils::credentials::{self, Credentials};

pub(crate) const FAR_FUTURE: i64 = 4_102_444_800_000;

pub(crate) fn saved_login(folder: &Path, deployment: &str, expires_at: i64) -> PathBuf {
    let path = folder.join("credentials.json");
    credentials::save(
        &path,
        &Credentials {
            token: "jwt-1".to_string(),
            token_id: "tid-1".to_string(),
            expires_at,
            deployment: deployment.to_string(),
        },
    )
    .unwrap();
    path
}
