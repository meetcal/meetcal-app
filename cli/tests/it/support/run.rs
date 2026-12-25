use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

static RUNS: AtomicUsize = AtomicUsize::new(0);

pub(crate) fn scratch(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("meetcal-it-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    folder
}

pub(crate) fn meetcal(base_url: &str, args: &[&str]) -> Output {
    let run = RUNS.fetch_add(1, Ordering::Relaxed);
    let folder = scratch(&format!("run-{run}"));
    let output = meetcal_in(&folder, base_url, args)
        .output()
        .expect("run meetcal");
    let _ = std::fs::remove_dir_all(&folder);
    output
}

pub(crate) fn meetcal_in(folder: &Path, base_url: &str, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_meetcal"));
    command
        .args(args)
        .env("MEETCAL_CONVEX_URL", base_url)
        .env("XDG_CONFIG_HOME", folder)
        .env("XDG_CACHE_HOME", folder)
        .env("MEETCAL_NO_UPDATE_CHECK", "1");
    command
}
