use crate::auth::{AuthContext, AuthState};
use crate::shared::legal::ContactEmail;
use crate::shared::loading::{Load, LoadState};
use crate::utils::api::{MinorAgeGroup, account_age_group};
use crate::utils::page;
use leptos::prelude::*;
use leptos_router::hooks::use_location;

const OPEN_TO_A_BLOCKED_ACCOUNT: [&str; 2] = ["/privacy", "/terms"];

pub const ACCOUNT_AGE_TITLE: &str = "Accounts Are for Ages 13 and Up";
pub const UNDER_13_BLOCKED: &str =
    "This account belongs to someone under 13, so it can’t be used with MeetCal.";
pub const UNDER_13_SUBSCRIPTION: &str = "If this account has a subscription, cancel it in the app store. It keeps renewing until you do.";
pub const UNDER_13_PARENT: &str =
    "If this is wrong, or to have a child’s information deleted, a parent or guardian can email";

#[component]
pub fn AgeGate() -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let path = use_location().pathname;
    let group = Load::new(
        move || match auth.state.get() {
            AuthState::SignedIn(user) => Some(user),
            AuthState::Loading | AuthState::SignedOut | AuthState::ConfigurationError(_) => None,
        },
        |_user: String| account_age_group(),
    );
    let blocked = Memo::new(move |_| {
        let minor = group.with(|state| match state {
            LoadState::Ready(group) => *group,
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
        });
        if minor.is_some() {
            page::stop_analytics();
        }
        minor == Some(MinorAgeGroup::Under13)
            && !OPEN_TO_A_BLOCKED_ACCOUNT.contains(&path.get().as_str())
    });

    move || blocked.get().then(account_blocked)
}

fn account_blocked() -> AnyView {
    view! {
        <div class="access-page age-block">
            <section class="access-card">
                <div class="access-heading" role="alert">
                    <h1>{ACCOUNT_AGE_TITLE}</h1>
                    <p>{UNDER_13_BLOCKED}</p>
                    <p>"To sign out or delete the account, open your profile at the top of the page."</p>
                    <p>{UNDER_13_SUBSCRIPTION}</p>
                    <p>{UNDER_13_PARENT} " " <ContactEmail /> "."</p>
                </div>
            </section>
        </div>
    }
    .into_any()
}
