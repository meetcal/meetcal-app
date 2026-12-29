use crate::js::error_message;
use crate::utils::error::{Error, Result};
use leptos::prelude::*;
use wasm_bindgen::{JsCast, JsValue, closure::Closure, prelude::wasm_bindgen};
use wasm_bindgen_futures::JsFuture;

pub const CLERK_PUBLISHABLE_KEY: Option<&str> = option_env!("CLERK_PUBLISHABLE_KEY");

const UNREACHABLE: &str = "The authentication service could not be reached.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthState {
    Loading,
    SignedOut,
    SignedIn(String),
    ConfigurationError(String),
}

#[derive(Clone, Copy)]
pub struct AuthContext {
    pub state: ReadSignal<AuthState>,
    set_state: WriteSignal<AuthState>,
    started: StoredValue<bool>,
    forget: fn(KeptForUser),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeptForUser {
    AccessPass,
    PremiumAnswers,
}

#[wasm_bindgen(module = "/src/auth_bridge.js")]
extern "C" {
    fn initialize_clerk(publishable_key: &str, callback: &js_sys::Function) -> js_sys::Promise;
    fn clerk_may_be_signed_in() -> bool;
    pub(crate) fn clerk_signed_in_user() -> Option<String>;

    pub(crate) fn mount_clerk_user_button(element: &web_sys::HtmlElement);
    pub(crate) fn unmount_clerk_user_button(element: &web_sys::HtmlElement);
    pub(crate) fn mount_clerk_sign_in(element: &web_sys::HtmlElement);
    pub(crate) fn unmount_clerk_sign_in(element: &web_sys::HtmlElement);
    fn open_clerk_sign_in() -> js_sys::Promise;

    fn clerk_session_token() -> js_sys::Promise;
    pub(crate) fn clerk_primary_email() -> Option<String>;
}

impl AuthContext {
    pub fn new(initial: AuthState) -> Self {
        let (state, set_state) = signal(initial);
        Self {
            state,
            set_state,
            started: StoredValue::new(false),
            forget: |_| {},
        }
    }

    pub fn prerendered(initial: AuthState) -> Self {
        let auth = Self::new(initial);
        auth.started.set_value(true);
        auth
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "Clerk starts once for the whole site, whatever page asked for it"
    )]
    pub fn require_sign_in(self) {
        if self.started.get_value() {
            return;
        }
        self.started.set_value(true);
        let Some(publishable_key) = CLERK_PUBLISHABLE_KEY else {
            self.set_state.set(AuthState::ConfigurationError(
                "Clerk is not configured for this deployment.".to_owned(),
            ));
            return;
        };
        if self.state.get_untracked() != AuthState::Loading {
            self.set_state.set(AuthState::Loading);
        }
        let set_state = self.set_state;
        let callback = Closure::<dyn Fn(JsValue)>::new(move |user_id: JsValue| {
            self.show(auth_state_for(user_id.as_string()), self.forget);
        });
        let initialization = initialize_clerk(publishable_key, callback.as_ref().unchecked_ref());
        callback.forget();
        leptos::task::spawn_local(async move {
            if let Err(error) = JsFuture::from(initialization).await {
                set_state.set(AuthState::ConfigurationError(error_message(&error, || {
                    UNREACHABLE.to_owned()
                })));
            }
        });
    }

    fn show(self, next: AuthState, forget: impl Fn(KeptForUser)) {
        let previous = self.state.get_untracked();
        if previous == next {
            return;
        }
        forget(KeptForUser::AccessPass);
        if leaves_premium_answers_behind(&previous, &next) {
            forget(KeptForUser::PremiumAnswers);
        }
        self.set_state.set(next);
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "Clerk opens its own window, which no page owns"
    )]
    pub fn open_sign_in(self) {
        self.require_sign_in();
        let opening = open_clerk_sign_in();
        leptos::task::spawn_local(async move {
            if let Err(error) = JsFuture::from(opening).await {
                leptos::logging::warn!(
                    "Clerk sign-in did not open: {}",
                    error_message(&error, || UNREACHABLE.to_owned())
                );
            }
        });
    }
}

pub fn provide_auth(needs_sign_in: bool, forget: fn(KeptForUser)) {
    let loads_now = needs_sign_in || clerk_may_be_signed_in();
    let auth = AuthContext {
        forget,
        ..AuthContext::new(initial_auth_state(loads_now))
    };
    provide_context(auth);
    if loads_now {
        auth.require_sign_in();
    }
}

pub fn initial_auth_state(loads_clerk_now: bool) -> AuthState {
    if loads_clerk_now {
        AuthState::Loading
    } else {
        AuthState::SignedOut
    }
}

pub fn leaves_premium_answers_behind(previous: &AuthState, next: &AuthState) -> bool {
    match next {
        AuthState::SignedOut => true,
        AuthState::SignedIn(now) => {
            matches!(previous, AuthState::SignedIn(before) if before != now)
        }
        AuthState::Loading | AuthState::ConfigurationError(_) => false,
    }
}

fn auth_state_for(user_id: Option<String>) -> AuthState {
    match user_id {
        Some(user_id) => AuthState::SignedIn(user_id),
        None => AuthState::SignedOut,
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "the token read without its error is this one"
)]
pub async fn session_token() -> Option<String> {
    requested_session_token().await.unwrap_or_else(|error| {
        leptos::logging::warn!("{error}");
        None
    })
}

pub async fn requested_session_token() -> Result<Option<String>> {
    match JsFuture::from(clerk_session_token()).await {
        Ok(token) => Ok(token.as_string().filter(|token| !token.is_empty())),
        Err(error) => Err(Error::new(format!(
            "No Clerk session token: {}",
            error_message(&error, || UNREACHABLE.to_owned())
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn auth_starts_loading_only_when_clerk_is_loaded_at_once() {
        assert_eq!(initial_auth_state(true), AuthState::Loading);
        assert_eq!(initial_auth_state(false), AuthState::SignedOut);
    }

    #[test]
    fn what_was_kept_for_a_user_is_forgotten_before_the_next_state_is_visible() {
        let owner = Owner::new();
        owner.set();
        let ada = AuthState::SignedIn("user_ada".to_owned());
        let bo = AuthState::SignedIn("user_bo".to_owned());
        let auth = AuthContext::new(ada.clone());
        let forgotten = RefCell::new(Vec::new());
        let forget = |kept: KeptForUser| {
            forgotten
                .borrow_mut()
                .push((kept, auth.state.get_untracked()));
        };

        auth.show(ada.clone(), forget);
        assert!(forgotten.borrow().is_empty());

        auth.show(bo.clone(), forget);
        assert_eq!(
            forgotten.take(),
            [
                (KeptForUser::AccessPass, ada.clone()),
                (KeptForUser::PremiumAnswers, ada)
            ]
        );
        assert_eq!(auth.state.get_untracked(), bo);
    }

    #[test]
    fn premium_answers_kept_on_this_device_go_when_their_user_signs_out_or_changes() {
        let ada = AuthState::SignedIn("user_ada".to_owned());
        let bo = AuthState::SignedIn("user_bo".to_owned());
        assert!(leaves_premium_answers_behind(&ada, &AuthState::SignedOut));
        assert!(leaves_premium_answers_behind(
            &AuthState::Loading,
            &AuthState::SignedOut
        ));
        assert!(leaves_premium_answers_behind(&ada, &bo));
        assert!(!leaves_premium_answers_behind(&AuthState::Loading, &ada));
        assert!(!leaves_premium_answers_behind(&ada, &ada));
    }

    #[test]
    fn clerk_user_ids_map_to_auth_states() {
        assert_eq!(
            auth_state_for(Some("user_1".to_owned())),
            AuthState::SignedIn("user_1".to_owned())
        );
        assert_eq!(auth_state_for(None), AuthState::SignedOut);
    }
}
