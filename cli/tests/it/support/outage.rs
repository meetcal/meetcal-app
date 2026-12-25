use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use super::server::{Reply, answer};

pub(crate) fn serve_around_an_outage(
    before: Vec<Reply>,
    refusing_for: Duration,
    after: Vec<Reply>,
) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind local test server");
    let address = listener.local_addr().unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&requests);

    thread::spawn(move || {
        answer_all(listener, before, &seen);
        thread::sleep(refusing_for);
        let listener = TcpListener::bind(address).expect("bind the same port again");
        answer_all(listener, after, &seen);
    });

    (format!("http://{address}"), requests)
}

fn answer_all(listener: TcpListener, replies: Vec<Reply>, seen: &Mutex<Vec<String>>) {
    let mut replies = replies.into_iter();
    while replies.len() > 0 {
        let Ok((stream, _)) = listener.accept() else {
            break;
        };
        answer(stream, seen, &mut |_| replies.next());
    }
}
