use super::board::alert_line;
use super::browser::{local_date, remove_local_work};
use crate::auth::{AuthContext, AuthState};
use crate::shared::loading::{Load, select_response};
use crate::shared::send::{Leaving, Send, SendState};
use crate::utils::api;
use leptos::prelude::*;

pub(crate) fn builder_path(meet: &str) -> String {
    let encoded = js_sys::encode_uri_component(meet)
        .as_string()
        .unwrap_or_default();
    format!("/schedule-builder?meet={encoded}")
}

#[component]
pub(crate) fn SavedSchedules() -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    move || match auth.state.get() {
        AuthState::SignedIn(user) => Some(view! { <DraftList user /> }),
        AuthState::Loading | AuthState::SignedOut | AuthState::ConfigurationError(_) => None,
    }
}

#[component]
fn DraftList(user: String) -> impl IntoView {
    let refreshes = RwSignal::new(0_u64);
    let drafts = Load::new(
        move || Some((user.clone(), refreshes.get())),
        |_: (String, u64)| api::builder_drafts(),
    );
    let delete = Send::new(
        move |meet: String| async move {
            api::delete_builder_draft(&meet).await?;
            remove_local_work(&meet);
            refreshes.try_update(|count| *count += 1);
            Ok(())
        },
        Leaving::Finish,
    );
    view! {
        <section class="builder-panel builder-drafts" aria-labelledby="builder-drafts-heading">
            <h2 id="builder-drafts-heading">"Saved Schedules"</h2>
            {move || alert_line(delete.failure(), "access-inline-error")}
            {move || {
                select_response(
                    drafts,
                    None,
                    "Loading your saved schedules…",
                    "your saved schedules",
                    |rows| {
                        if rows.is_empty() {
                            return view! { <p class="builder-help">"No saved schedules yet."</p> }
                                .into_any();
                        }
                        view! {
                            <ul class="builder-list">
                                {rows
                                    .iter()
                                    .map(|draft| {
                                        let meet = draft.meet.clone();
                                        let label = meet.clone();
                                        let busy = meet.clone();
                                        view! {
                                            <li class="builder-list-row">
                                                <a class="builder-list-link" href=builder_path(&draft.meet)>
                                                    {draft.meet.clone()}
                                                </a>
                                                <span class="builder-list-meta">
                                                    {format!("Saved {}", local_date(draft.updated_at))}
                                                </span>
                                                <button
                                                    type="button"
                                                    class="builder-button-quiet"
                                                    aria-label=format!("Delete the saved schedule for {label}")
                                                    disabled=move || {
                                                        delete
                                                            .with(|state| state == SendState::Sending(&busy))
                                                    }
                                                    on:click=move |_| delete.ask(meet.clone())
                                                >
                                                    "Delete"
                                                </button>
                                            </li>
                                        }
                                    })
                                    .collect_view()}
                            </ul>
                        }
                            .into_any()
                    },
                )
            }}
        </section>
    }
}
