use super::board::alert_line;
use super::browser::{focus_element, local_date, read_local_work, remove_local_work};
use super::confirm::{Question, confirm_panel};
use super::models::{LocalWork, delete_unsaved_message};
use crate::auth::{AuthContext, AuthState};
use crate::shared::loading::{Load, select_response};
use crate::shared::send::{Leaving, Send};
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
        move |(draft, local): (api::DraftSummary, Option<LocalWork>)| async move {
            let result = api::delete_builder_draft(&draft).await;
            refreshes.try_update(|count| *count += 1);
            result?;
            if local.is_some() && read_local_work(&draft.meet) == local {
                remove_local_work(&draft.meet);
            }
            Ok(())
        },
        Leaving::Finish,
    );
    let unsaved_delete = RwSignal::new(None::<(api::DraftSummary, Option<LocalWork>)>);
    let pressed_delete = StoredValue::new(String::new());
    let delete_now = move |snapshot| {
        unsaved_delete.set(None);
        delete.ask(snapshot);
    };
    view! {
        {move || {
            unsaved_delete
                .get()
                .map(|snapshot| {
                    confirm_panel(
                        Question {
                            message_id: "builder-delete-message",
                            title: "Delete Your Unsaved Edits Too?",
                            message: delete_unsaved_message(&snapshot.0.meet),
                            confirm: "Delete Schedule and Edits",
                            keep: "Keep Schedule",
                        },
                        Signal::stored(false),
                        Callback::new(move |()| delete_now(snapshot.clone())),
                        Callback::new(move |()| {
                            unsaved_delete.set(None);
                            focus_element(&pressed_delete.get_value());
                        }),
                    )
                })
        }}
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
                                    .enumerate()
                                    .map(|(row, draft)| {
                                        let id = format!("builder-delete-{row}");
                                        let pressed = id.clone();
                                        let meet = draft.meet.clone();
                                        let label = meet.clone();
                                        let saved = draft.clone();
                                        view! {
                                            <li class="builder-list-row">
                                                <a class="builder-list-link" href=builder_path(&draft.meet)>
                                                    {draft.meet.clone()}
                                                </a>
                                                <span class="builder-list-meta">
                                                    {format!("Saved {}", local_date(draft.updated_at))}
                                                </span>
                                                <button
                                                    id=id
                                                    type="button"
                                                    class="builder-button-quiet"
                                                    aria-label=format!("Delete the saved schedule for {label}")
                                                    disabled=move || delete.is_sending()
                                                    on:click=move |_| {
                                                        let local = read_local_work(&meet);
                                                        if local.as_ref().is_some_and(|work| work.unsaved) {
                                                            pressed_delete.set_value(pressed.clone());
                                                            unsaved_delete.set(Some((saved.clone(), local)));
                                                        } else {
                                                            delete_now((saved.clone(), local));
                                                        }
                                                    }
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
