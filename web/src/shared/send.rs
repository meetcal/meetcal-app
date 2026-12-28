use crate::utils::error::Result;
use futures::future::{AbortHandle, FutureExt, LocalBoxFuture, abortable};
use leptos::prelude::*;
use leptos::task::spawn_local;
use std::future::Future;
use std::rc::Rc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Leaving {
    Cancel,
    Finish,
}

#[derive(Debug, PartialEq)]
pub(crate) enum SendState<'a, A, T> {
    Idle,
    Sending(&'a A),
    Failed { asked: &'a A, message: &'a str },
    Done(&'a T),
}

enum Phase<A, T> {
    Idle,
    Sending(A),
    Failed { asked: A, message: String },
    Done(T),
}

type Request<A, T> = Rc<dyn Fn(A) -> LocalBoxFuture<'static, Result<T>>>;

pub(crate) struct Send<A: 'static, T: 'static> {
    phase: RwSignal<Phase<A, T>, LocalStorage>,
    request: StoredValue<Request<A, T>, LocalStorage>,
    in_flight: StoredValue<Option<AbortHandle>, LocalStorage>,
    leaving: Leaving,
}

impl<A: 'static, T: 'static> Clone for Send<A, T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<A: 'static, T: 'static> Copy for Send<A, T> {}

#[expect(
    clippy::disallowed_methods,
    reason = "`Send` runs its requests here, and aborts one its page no longer wants"
)]
impl<A: Clone + 'static, T: 'static> Send<A, T> {
    pub(crate) fn new<Fut>(request: impl Fn(A) -> Fut + 'static, leaving: Leaving) -> Self
    where
        Fut: Future<Output = Result<T>> + 'static,
    {
        let request: Request<A, T> = Rc::new(move |action| request(action).boxed_local());
        let send = Self {
            phase: RwSignal::new_local(Phase::Idle),
            request: StoredValue::new_local(request),
            in_flight: StoredValue::new_local(None),
            leaving,
        };
        on_cleanup(move || send.cancel());
        send
    }

    pub(crate) fn ask(&self, action: A) {
        if let Some(sending) = self.begin(action) {
            spawn_local(sending);
        }
    }

    pub(crate) fn retry(&self) {
        let failed = self.phase.with_untracked(|phase| match phase {
            Phase::Failed { asked, .. } => Some(asked.clone()),
            Phase::Idle | Phase::Sending(_) | Phase::Done(_) => None,
        });
        if let Some(asked) = failed {
            self.ask(asked);
        }
    }

    pub(crate) fn reset(&self) {
        self.cancel();
        self.phase.set(Phase::Idle);
    }

    pub(crate) fn with<R>(&self, read: impl FnOnce(SendState<'_, A, T>) -> R) -> R {
        self.phase.with(|phase| read(state_of(phase)))
    }

    pub(crate) fn is_sending(&self) -> bool {
        self.phase.with(|phase| matches!(phase, Phase::Sending(_)))
    }

    pub(crate) fn failure(&self) -> Option<String> {
        self.with(|state| match state {
            SendState::Failed { message, .. } => Some(message.to_owned()),
            SendState::Idle | SendState::Sending(_) | SendState::Done(_) => None,
        })
    }

    fn cancel(&self) {
        if let Some(request) = self.in_flight.try_update_value(Option::take).flatten() {
            request.abort();
        }
    }

    fn begin(&self, action: A) -> Option<LocalBoxFuture<'static, ()>> {
        if self.leaving == Leaving::Finish && untrack(|| self.is_sending()) {
            return None;
        }
        self.cancel();
        let phase = self.phase;
        phase.set(Phase::Sending(action.clone()));
        let request = self.request.get_value();
        let answer = untrack(|| request(action.clone()));
        let sending = async move {
            let answered = match answer.await {
                Ok(done) => Phase::Done(done),
                Err(error) => Phase::Failed {
                    asked: action,
                    message: error.to_string(),
                },
            };
            phase.try_set(answered);
        };
        Some(match self.leaving {
            Leaving::Finish => sending.boxed_local(),
            Leaving::Cancel => {
                let (sending, handle) = abortable(sending);
                self.in_flight.set_value(Some(handle));
                sending.map(|_| ()).boxed_local()
            }
        })
    }
}

fn state_of<A, T>(phase: &Phase<A, T>) -> SendState<'_, A, T> {
    match phase {
        Phase::Idle => SendState::Idle,
        Phase::Sending(asked) => SendState::Sending(asked),
        Phase::Failed { asked, message } => SendState::Failed { asked, message },
        Phase::Done(done) => SendState::Done(done),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::error::Error;
    use futures::channel::oneshot;
    use futures::executor::block_on;
    use std::cell::RefCell;

    type Answer = oneshot::Receiver<Result<u32>>;

    fn answered_later(
        leaving: Leaving,
        answers: Vec<Answer>,
        finished: Rc<RefCell<u32>>,
    ) -> Send<&'static str, u32> {
        let answers = RefCell::new(answers.into_iter());
        Send::new(
            move |_| {
                let answer = answers.borrow_mut().next();
                let finished = finished.clone();
                async move {
                    let answer = answer.ok_or_else(|| Error::new("asked too often"))?.await?;
                    *finished.borrow_mut() += 1;
                    answer
                }
            },
            leaving,
        )
    }

    #[test]
    fn leaving_the_page_stops_a_request_to_cancel_and_lets_a_request_to_finish_finish() {
        for (leaving, finishes) in [(Leaving::Cancel, 0), (Leaving::Finish, 1)] {
            let owner = Owner::new();
            owner.set();
            let (answer, asked) = oneshot::channel();
            let finished = Rc::new(RefCell::new(0));
            let send = answered_later(leaving, vec![asked], finished.clone());
            let sending = send.begin("save").unwrap();
            owner.cleanup();
            answer.send(Ok(1)).unwrap();
            block_on(sending);
            assert_eq!(*finished.borrow(), finishes, "{leaving:?}");
        }
    }

    #[test]
    fn a_failure_keeps_what_was_asked_and_a_new_answer_replaces_it() {
        let owner = Owner::new();
        owner.set();
        let (failure, first) = oneshot::channel();
        let (success, second) = oneshot::channel();
        let send = answered_later(Leaving::Finish, vec![first, second], Rc::default());
        send.with(|state| assert_eq!(state, SendState::Idle));

        let sending = send.begin("approve").unwrap();
        send.with(|state| assert_eq!(state, SendState::Sending(&"approve")));
        failure.send(Err(Error::new("offline"))).unwrap();
        block_on(sending);
        send.with(|state| {
            assert_eq!(
                state,
                SendState::Failed {
                    asked: &"approve",
                    message: "offline"
                }
            );
        });

        let sending = send.begin("approve").unwrap();
        success.send(Ok(7)).unwrap();
        block_on(sending);
        send.with(|state| assert_eq!(state, SendState::Done(&7)));
        send.reset();
        send.with(|state| assert_eq!(state, SendState::Idle));
    }

    #[test]
    fn a_second_ask_waits_out_a_request_to_finish_and_replaces_a_request_to_cancel() {
        let owner = Owner::new();
        owner.set();
        let (_unanswered, first) = oneshot::channel();
        let save = answered_later(Leaving::Finish, vec![first], Rc::default());
        let _saving = save.begin("first").unwrap();
        assert!(save.begin("second").is_none());
        save.with(|state| assert_eq!(state, SendState::Sending(&"first")));

        let (old, first) = oneshot::channel();
        let (new, second) = oneshot::channel();
        let search = answered_later(Leaving::Cancel, vec![first, second], Rc::default());
        let replaced = search.begin("first").unwrap();
        let current = search.begin("second").unwrap();
        old.send(Ok(1)).unwrap();
        new.send(Ok(2)).unwrap();
        block_on(current);
        block_on(replaced);
        search.with(|state| assert_eq!(state, SendState::Done(&2)));
    }
}
