use crate::{
    auth::{AuthContext, AuthState, mount_clerk_sign_in, unmount_clerk_sign_in},
    components::clerk_mount::ClerkMount,
    components::plans::MANAGED_IN_THE_APP,
    components::store_links::{APP_STORE_URL, PLAY_STORE_URL},
    routes::{
        PRICING_PATH,
        catalog::{DataPageLink, FirstView},
    },
    shared::ui::{DataPage, DataStatus, SearchFieldLoading, TableSkeleton},
    utils::{
        api::{PassRefusal, check_access},
        page,
    },
};
use leptos::prelude::*;
use leptos_router::components::A;

const ACCESS_RECHECK_AFTER_MS: f64 = 10.0 * 60.0 * 1000.0;

#[derive(Clone, Debug, PartialEq, Eq)]
enum AccessState {
    Unchecked,
    Checking,
    SignedOut,
    Paid,
    Unpaid,
    Error(String),
}

#[derive(Clone, Copy)]
pub struct AccessContext {
    auth: AuthContext,
    state: RwSignal<AccessState>,
    checked: StoredValue<Option<(String, f64)>>,
    latest_check: StoredValue<u64>,
    open_gates: StoredValue<usize>,
}

pub fn provide_access() {
    let auth = expect_context::<AuthContext>();
    let access = AccessContext {
        auth,
        state: RwSignal::new(AccessState::Checking),
        checked: StoredValue::new(None),
        latest_check: StoredValue::new(0),
        open_gates: StoredValue::new(0),
    };
    provide_context(access);

    Effect::new(move |_| match auth.state.get() {
        AuthState::Loading => access.show(AccessState::Checking),
        AuthState::SignedOut => {
            access.checked.set_value(None);
            access.show(AccessState::SignedOut);
        }
        AuthState::ConfigurationError(message) => access.show(AccessState::Error(message)),
        AuthState::SignedIn(user_id) if access.gate_open() => access.check(user_id, true),
        AuthState::SignedIn(_) => access.forget(),
    });
}

impl AccessContext {
    fn gate_open(&self) -> bool {
        self.open_gates.try_get_value().is_some_and(|open| open > 0)
    }

    fn forget(self) {
        self.latest_check.update_value(|latest| *latest += 1);
        self.checked.set_value(None);
        self.show(AccessState::Unchecked);
    }

    fn recheck_on_return(self) {
        let visible = web_sys::window()
            .and_then(|window| window.document())
            .is_some_and(|document| !document.hidden());
        if !visible || !self.gate_open() || !rechecks_on_return(&self.state.get_untracked()) {
            return;
        }
        if let AuthState::SignedIn(user_id) = self.auth.state.get_untracked() {
            self.check(user_id, true);
        }
    }

    fn show(&self, next: AccessState) {
        if self.state.get_untracked() != next {
            self.state.set(next);
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "one access check serves every gated page, so it outlives the page that started it"
    )]
    fn check(self, user_id: String, show_checking: bool) {
        let Some(check) = self.latest_check.try_update_value(|latest| {
            *latest += 1;
            *latest
        }) else {
            return;
        };
        if show_checking {
            self.show(AccessState::Checking);
        }
        let previous = self.checked.get_value();
        if !show_checking {
            self.checked
                .set_value(Some((user_id.clone(), js_sys::Date::now())));
        }
        leptos::task::spawn_local(async move {
            let result = check_access().await;
            let is_latest = self
                .latest_check
                .try_with_value(|latest| *latest == check)
                .unwrap_or(false);
            if !is_latest || self.auth.state.get_untracked() != AuthState::SignedIn(user_id.clone())
            {
                return;
            }
            if !show_checking && keeps_the_page_on_a_background_check(&result) {
                self.checked.set_value(previous);
                return;
            }
            self.checked.set_value(Some((user_id, js_sys::Date::now())));
            self.show(access_for(result));
        });
    }

    fn refresh(self) {
        let AuthState::SignedIn(user_id) = self.auth.state.get_untracked() else {
            return;
        };
        let checked_at = self.checked.with_value(|checked| {
            checked
                .as_ref()
                .filter(|(checked_user, _)| *checked_user == user_id)
                .map(|(_, at)| *at)
        });
        match recheck_on_open(&self.state.get_untracked(), checked_at, js_sys::Date::now()) {
            Recheck::No => {}
            Recheck::InBackground => self.check(user_id, false),
            Recheck::Showing => self.check(user_id, true),
        }
    }

    fn retry(self) {
        match self.auth.state.get_untracked() {
            AuthState::SignedIn(user_id) => self.check(user_id, true),
            AuthState::Loading | AuthState::SignedOut | AuthState::ConfigurationError(_) => {
                page::reload()
            }
        }
    }
}

fn access_for(result: Result<(), PassRefusal>) -> AccessState {
    match result {
        Ok(()) => AccessState::Paid,
        Err(PassRefusal::SubscriptionRequired) => AccessState::Unpaid,
        Err(PassRefusal::SignedOut) => AccessState::SignedOut,
        Err(PassRefusal::Unavailable(message)) => AccessState::Error(message),
    }
}

fn rechecks_on_return(state: &AccessState) -> bool {
    matches!(state, AccessState::Unpaid | AccessState::Error(_))
}

fn keeps_the_page_on_a_background_check(result: &Result<(), PassRefusal>) -> bool {
    matches!(result, Err(PassRefusal::Unavailable(_)))
}

#[derive(Debug, PartialEq, Eq)]
enum Recheck {
    No,
    InBackground,
    Showing,
}

fn recheck_on_open(state: &AccessState, checked_at: Option<f64>, now: f64) -> Recheck {
    match state {
        AccessState::Checking => Recheck::No,
        AccessState::Paid if checked_at.is_some_and(|at| now - at < ACCESS_RECHECK_AFTER_MS) => {
            Recheck::No
        }
        AccessState::Paid => Recheck::InBackground,
        AccessState::Unchecked
        | AccessState::SignedOut
        | AccessState::Unpaid
        | AccessState::Error(_) => Recheck::Showing,
    }
}

#[component]
pub fn SubscriptionGate(page: DataPageLink, children: ChildrenFn) -> impl IntoView {
    let access = expect_context::<AccessContext>();
    access.auth.require_sign_in();
    let tab_shown = StoredValue::new_local(None::<WindowListenerHandle>);
    Effect::new(move |_| {
        tab_shown.set_value(Some(window_event_listener(
            leptos::ev::visibilitychange,
            move |_| access.recheck_on_return(),
        )));
    });
    access.open_gates.update_value(|open| *open += 1);
    on_cleanup(move || {
        if let Some(listener) = tab_shown.try_update_value(Option::take).flatten() {
            listener.remove();
        }
        access
            .open_gates
            .try_update_value(|open| *open = open.saturating_sub(1));
    });
    access.refresh();

    view! {
        {move || match access.state.get() {
            AccessState::Unchecked | AccessState::Checking => view! {
                <DataPage page>
                    <p class="visually-hidden" role="status">"Checking your access"</p>
                    {match page.first_view {
                        FirstView::Table { columns } => Some(view! { <TableSkeleton columns /> }.into_any()),
                        FirstView::Search { field, prompt } => Some(view! { <SearchFieldLoading field /> <DataStatus message=prompt /> }.into_any()),
                        FirstView::Form => None,
                    }}
                </DataPage>
            }.into_any(),
            AccessState::SignedOut => view! {
                <AccessShell>
                    <ClerkSignIn topic=page.topic()>
                        <p>{page.intro}</p>
                        <p class="access-requirements">"This page needs a MeetCal account and a subscription. " <A href=PRICING_PATH>"See Plans and Prices"</A></p>
                    </ClerkSignIn>
                </AccessShell>
            }.into_any(),
            AccessState::Paid => children().into_any(),
            AccessState::Unpaid => view! {
                <MobileSubscriptionPage />
            }.into_any(),
            AccessState::Error(message) => view! {
                <AccessShell>
                    <div class="access-status access-error" role="alert">
                        <h1>"We Couldn’t Verify Your Access"</h1>
                        <p>{message}</p>
                        <button class="access-button" type="button" on:click=move |_| access.retry()>
                            "Try Again"
                        </button>
                    </div>
                </AccessShell>
            }.into_any(),
        }}
    }
}

#[component]
fn AccessShell(children: Children) -> impl IntoView {
    view! {
        <div class="access-page">
            <section class="access-card">{children()}</section>
        </div>
    }
}

#[component]
pub fn ClerkSignIn(topic: &'static str, children: Children) -> impl IntoView {
    view! {
        <div class="access-heading">
            <p class="data-eyebrow">"Sign In to Continue"</p>
            <strong class="access-topic">{topic}</strong>
            {children()}
        </div>
        <ClerkMount class="clerk-sign-in" mount=mount_clerk_sign_in unmount=unmount_clerk_sign_in />
    }
}

#[component]
pub fn MobileSubscriptionPage() -> impl IntoView {
    view! {
        <AccessShell>
            <div class="access-heading">
                <p class="data-eyebrow">"MeetCal Subscription"</p>
                <h1>"Continue in the MeetCal App"</h1>
                <p>{MANAGED_IN_THE_APP} " Sign in there with the same account you use on the web."</p>
            </div>
            <div class="purchase-benefits" role="group" aria-label="Subscription benefits">
                <span>"Qualifying Totals"</span>
                <span>"Standards"</span>
                <span>"Results and Rankings"</span>
                <span>"Competition Records"</span>
            </div>
            <div class="mobile-subscription-links" role="group" aria-label="Open MeetCal on mobile">
                <a class="access-button" href=APP_STORE_URL>"Open on iPhone or iPad"</a>
                <a class="access-button access-button-secondary" href=PLAY_STORE_URL>"Open on Android"</a>
            </div>
            <p class="purchase-disclaimer">"In the app, open any premium feature to subscribe, or open My Profile, then Customer Support, to change, restore, or cancel a subscription. Existing access will appear here after the app store and MeetCal finish syncing your account."</p>
        </AccessShell>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE_MS: f64 = 60_000.0;

    #[test]
    fn a_recent_grant_is_not_checked_again_when_a_page_opens() {
        let now = 100.0 * MINUTE_MS;
        assert_eq!(
            recheck_on_open(
                &AccessState::Paid,
                Some(now - ACCESS_RECHECK_AFTER_MS + 1.0),
                now
            ),
            Recheck::No
        );
        assert_eq!(
            recheck_on_open(&AccessState::Paid, Some(now - ACCESS_RECHECK_AFTER_MS), now),
            Recheck::InBackground
        );
        assert_eq!(
            recheck_on_open(&AccessState::Paid, Some(now - MINUTE_MS), now),
            Recheck::No
        );
        assert_eq!(
            recheck_on_open(&AccessState::Paid, Some(now - 11.0 * MINUTE_MS), now),
            Recheck::InBackground
        );
        assert_eq!(
            recheck_on_open(&AccessState::Paid, None, now),
            Recheck::InBackground
        );
    }

    #[test]
    fn a_user_no_page_has_checked_is_checked_when_one_opens() {
        assert_eq!(
            recheck_on_open(&AccessState::Unchecked, None, 0.0),
            Recheck::Showing
        );
    }

    #[test]
    fn a_running_check_is_left_alone_and_a_refusal_is_checked_again() {
        assert_eq!(
            recheck_on_open(&AccessState::Checking, None, 0.0),
            Recheck::No
        );
        assert_eq!(
            recheck_on_open(&AccessState::Unpaid, Some(0.0), 1.0),
            Recheck::Showing
        );
        assert_eq!(
            recheck_on_open(&AccessState::Error("offline".to_owned()), None, 0.0),
            Recheck::Showing
        );
    }

    #[test]
    fn returning_to_the_tab_checks_again_after_a_refusal_or_a_failed_check() {
        assert!(rechecks_on_return(&AccessState::Unpaid));
        assert!(rechecks_on_return(&AccessState::Error(
            "pending".to_owned()
        )));
        for settled in [
            AccessState::Unchecked,
            AccessState::Checking,
            AccessState::SignedOut,
            AccessState::Paid,
        ] {
            assert!(!rechecks_on_return(&settled));
        }
    }

    #[test]
    fn the_pass_answer_maps_to_access() {
        assert_eq!(access_for(Ok(())), AccessState::Paid);
        assert_eq!(
            access_for(Err(PassRefusal::SubscriptionRequired)),
            AccessState::Unpaid
        );
        assert_eq!(
            access_for(Err(PassRefusal::SignedOut)),
            AccessState::SignedOut
        );
        assert_eq!(
            access_for(Err(PassRefusal::Unavailable("offline".to_owned()))),
            AccessState::Error("offline".to_owned())
        );
    }

    #[test]
    fn only_an_unavailable_check_keeps_a_page_already_open() {
        assert!(keeps_the_page_on_a_background_check(&Err(
            PassRefusal::Unavailable("offline".to_owned())
        )));
        assert!(!keeps_the_page_on_a_background_check(&Err(
            PassRefusal::SubscriptionRequired
        )));
        assert!(!keeps_the_page_on_a_background_check(&Err(
            PassRefusal::SignedOut
        )));
        assert!(!keeps_the_page_on_a_background_check(&Ok(())));
    }
}
