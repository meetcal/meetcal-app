use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use crate::support::run::scratch;

const STAND_INS: &str = r#"
mise() {
  echo "$*" >> "$CALLS"
  case "$*" in
    *mcpAccess:uploadUrl*) echo '"http://upload.invalid"' ;;
    *--from-file*) cat "${@: -1}" >> "$CALLS" ;;
  esac
}
curl() {
  echo '{"storageId":"stored-worker"}'
}
"#;

fn install(version: &str, worker: &[u8]) -> (Output, String) {
    let folder = scratch(&format!("report-worker-{version}-{}", worker.len()));
    fs::create_dir_all(&folder).unwrap();
    let place = |name: &str, contents: &[u8]| {
        let path = folder.join(name);
        fs::write(&path, contents).unwrap();
        path
    };
    let calls = place("calls", b"");
    let output = Command::new("bash")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/install-report-worker.sh"))
        .args([version, "--file"])
        .arg(place("worker", worker))
        .arg("--prod")
        .env("BASH_ENV", place("stand-ins.sh", STAND_INS.as_bytes()))
        .env("CALLS", &calls)
        .output()
        .unwrap();
    let called = fs::read_to_string(&calls).unwrap();
    fs::remove_dir_all(folder).unwrap();
    (output, called)
}

#[test]
fn a_worker_is_installed_only_under_the_version_it_was_built_as() {
    let built = b"\x7fELF\0\xffreport-worker-version=4.2.0;\0rest";
    for version in ["4.2.0", "4.2.0-dev"] {
        let (output, calls) = install(version, built);
        let errors = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{errors}");
        assert!(
            calls.contains(&format!("MCP_WORKER_VERSION={version}\n")),
            "{calls}"
        );
        assert!(calls.contains("MCP_WORKER_ID=stored-worker\n"), "{calls}");
    }
    for (version, worker, reason) in [
        ("4.3.0", built.as_slice(), "is CLI 4.2.0, not 4.3.0"),
        ("4.2.0", b"\x7fELF old build".as_slice(), "names no version"),
    ] {
        let (output, calls) = install(version, worker);
        let errors = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success());
        assert!(errors.contains(reason), "{errors}");
        assert_eq!(calls, "", "nothing may reach Convex");
    }
}
