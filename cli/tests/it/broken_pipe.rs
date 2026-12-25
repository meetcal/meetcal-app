use serde_json::json;

use crate::support::answers::text;
use crate::support::run::{meetcal_in, scratch};
use crate::support::server::serve;
use std::io::{BufRead, BufReader, Read};
use std::process::Stdio;

#[test]
fn a_reader_closing_the_pipe_ends_the_run_quietly() {
    let clubs: Vec<String> = (0..20_000)
        .map(|n| format!("Test Barbell Club Number {n}"))
        .collect();
    let (base_url, _requests) = serve(vec![text(json!(clubs))]);
    let folder = scratch("broken-pipe");
    let mut child = meetcal_in(&folder, &base_url, &["clubs", "--format", "csv"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run meetcal");

    let mut first = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut first)
        .expect("read the first line");
    assert_eq!(first, "club\n");

    let status = child.wait().expect("wait for meetcal");
    let mut stderr = String::new();
    child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut stderr)
        .unwrap();
    assert!(!stderr.contains("panicked"), "stderr: {stderr}");
    assert_eq!(status.code(), Some(0), "stderr: {stderr}");
}
