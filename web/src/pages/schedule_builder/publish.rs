use super::board::alert_line;
use super::browser::local_date;
use super::models::publication_status_label;
use crate::auth::{AuthContext, AuthState};
use crate::shared::loading::{Load, LoadState, load_error};
use crate::shared::ui::DataStatus;
use crate::utils::api::{
    self, Basis, Publications, PublishOutcome, PublishStatus, ScheduleBase, Work,
};
use futures::future::{AbortHandle, abortable};
use leptos::prelude::*;
use leptos::task::spawn_local;

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    Ready,
    Publishing,
    Published { outcome: PublishOutcome, work: Work },
}

impl Phase {
    fn outcome_for(&self, work: Option<&Work>) -> Option<&PublishOutcome> {
        match self {
            Phase::Published {
                outcome,
                work: published,
            } if work == Some(published) => Some(outcome),
            Phase::Ready | Phase::Publishing | Phase::Published { .. } => None,
        }
    }
}

fn after_publish(work: Work, outcome: &PublishOutcome) -> Work {
    if outcome.status == PublishStatus::Live {
        Work {
            options: work.options,
            edits: Vec::new(),
            basis: Basis {
                base: ScheduleBase::Published,
                base_version: outcome.version.clone(),
            },
        }
    } else {
        work
    }
}

#[component]
pub(crate) fn PublishPanel(
    meet: String,
    work: Memo<Option<Work>>,
    on_published: Callback<Work>,
    publishing: RwSignal<bool>,
) -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let meet = StoredValue::new(meet);
    view! {
        <section
            class="builder-panel builder-publish no-print"
            aria-labelledby="builder-publish-heading"
        >
            <h2 id="builder-publish-heading">"Publish to MeetCal"</h2>
            {move || match auth.state.get() {
                AuthState::SignedIn(user) => {
                    view! { <SignedInPublish meet=meet.get_value() user work on_published in_flight_edits=publishing /> }
                        .into_any()
                }
                AuthState::Loading => {
                    view! { <DataStatus message="Checking your sign-in…" /> }.into_any()
                }
                AuthState::SignedOut | AuthState::ConfigurationError(_) => {
                    view! {
                        <button
                            class="builder-button"
                            type="button"
                            disabled=matches!(
                                auth.state.get_untracked(),
                                AuthState::ConfigurationError(_)
                            )
                            on:click=move |_| auth.open_sign_in()
                        >
                            "Sign In to Publish"
                        </button>
                    }
                        .into_any()
                }
            }}
        </section>
    }
}

fn published_message(outcome: &PublishOutcome) -> (&'static str, String) {
    let sessions = if outcome.sessions == 1 {
        "1 session".to_owned()
    } else {
        format!("{} sessions", outcome.sessions)
    };
    let athletes = if outcome.athletes == 1 {
        "1 athlete".to_owned()
    } else {
        format!("{} athletes", outcome.athletes)
    };
    match outcome.status {
        PublishStatus::Live => (
            "Live on MeetCal",
            format!("{sessions} and {athletes} are on MeetCal now."),
        ),
        PublishStatus::Pending => (
            "Sent for Review",
            format!("MeetCal will review the {sessions} and {athletes} before they go live."),
        ),
    }
}

#[component]
fn SignedInPublish(
    meet: String,
    user: String,
    work: Memo<Option<Work>>,
    on_published: Callback<Work>,
    in_flight_edits: RwSignal<bool>,
) -> impl IntoView {
    let refreshes = RwSignal::new(0_u64);
    let meet = StoredValue::new(meet);
    let publications = Load::new(
        move || Some((meet.get_value(), user.clone(), refreshes.get())),
        |(meet, _, _): (String, String, u64)| async move { api::schedule_publications(&meet).await },
    );
    let email = RwSignal::new(crate::auth::clerk_primary_email().unwrap_or_default());
    let phase = RwSignal::new(Phase::Ready);
    let error = RwSignal::new(None::<String>);
    let in_flight = StoredValue::new_local(None::<AbortHandle>);
    on_cleanup(move || {
        if let Some(publish) = in_flight.try_update_value(Option::take).flatten() {
            publish.abort();
            in_flight_edits.try_set(false);
        }
    });
    let publishing = Memo::new(move |_| phase.get() == Phase::Publishing);
    let shown_outcome = Memo::new(move |_| {
        phase.with(|phase| work.with(|work| phase.outcome_for(work.as_ref()).cloned()))
    });
    let publish = move || {
        let Some(sent) = work.get_untracked() else {
            return;
        };
        if publishing.get_untracked() {
            return;
        }
        let contact = email.get_untracked().trim().to_owned();
        error.set(None);
        phase.set(Phase::Publishing);
        in_flight_edits.set(true);
        let (task, handle) = abortable(async move {
            let contact = (!contact.is_empty()).then_some(contact.as_str());
            let outcome = api::publish_schedule(&meet.get_value(), &sent, contact).await?;
            let work = after_publish(sent, &outcome);
            anyhow::Ok((outcome, work))
        });
        in_flight.set_value(Some(handle));
        spawn_local(async move {
            let Ok(result) = task.await else {
                return;
            };
            in_flight_edits.try_set(false);
            match result {
                Ok((outcome, published)) => {
                    if work.with_untracked(|work| work.as_ref() != Some(&published)) {
                        on_published.run(published.clone());
                    }
                    phase.try_set(Phase::Published {
                        outcome,
                        work: published,
                    });
                    refreshes.try_update(|count| *count += 1);
                }
                Err(message) => {
                    error.try_set(Some(message.to_string()));
                    phase.try_set(Phase::Ready);
                }
            }
        });
    };
    view! {
        {move || match shown_outcome.get() {
            Some(outcome) => {
                let (heading, message) = published_message(&outcome);
                view! {
                    <div class="builder-published" role="status">
                        <h3>{heading}</h3>
                        <p>{message}</p>
                    </div>
                }
                    .into_any()
            }
            None => {
                view! {
                    <form
                        class="builder-publish-form"
                        novalidate=true
                        on:submit=move |event| {
                            event.prevent_default();
                            publish();
                        }
                    >
                        <label class="builder-field">
                            <span>"Contact Email"</span>
                            <input
                                class="builder-input"
                                type="email"
                                autocomplete="email"
                                prop:value=move || email.get()
                                on:input=move |event| email.set(event_target_value(&event))
                            />
                        </label>
                        {move || alert_line(error.get(), "access-inline-error")}
                        <button
                            class="builder-button"
                            type="submit"
                            disabled=move || publishing.get() || work.with(Option::is_none)
                        >
                            {move || if publishing.get() { "Publishing…" } else { "Publish" }}
                        </button>
                    </form>
                }
                    .into_any()
            }
        }}
        {move || {
            publications
                .with(|state| match state {
                    LoadState::Idle | LoadState::Loading => {
                        view! { <DataStatus message="Loading your publishes…" /> }.into_any()
                    }
                    LoadState::Failed(message) => {
                        load_error("your publishes", message, move || publications.retry())
                    }
                    LoadState::Ready(answer) => {
                        view! { <PublicationList answer=answer.clone() /> }.into_any()
                    }
                })
        }}
    }
}

#[component]
fn PublicationList(answer: Publications) -> impl IntoView {
    let standing = if answer.organizer {
        "You organize this meet, so your publishes go live at once."
    } else {
        "A meet’s first publish is reviewed before it goes live; once it’s approved, you organize the meet and later publishes go live at once."
    };
    view! {
        <p class="builder-help">{standing}</p>
        {(!answer.publications.is_empty())
            .then(|| {
                view! {
                    <h3 class="builder-subheading">"Your Publishes"</h3>
                    <ul class="builder-list">
                        {answer
                            .publications
                            .into_iter()
                            .map(|publication| {
                                view! {
                                    <li class="builder-list-row" data-id=publication.id>
                                        <span class="builder-status-pill">
                                            {publication_status_label(publication.status)}
                                        </span>
                                        <span>{local_date(publication.created_at)}</span>
                                    </li>
                                }
                            })
                            .collect_view()}
                    </ul>
                }
            })}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::api::{BuilderEdit, BuilderOptions, Grouping, SessionOrder};

    fn options() -> BuilderOptions {
        BuilderOptions {
            days: Vec::new(),
            session_minutes: 120,
            break_minutes: 0,
            max_athletes_per_platform: 15,
            max_sessions_per_day: None,
            platforms: vec!["Red".to_owned()],
            grouping: Grouping::WeightClass,
            separate_age_groups: true,
            order: SessionOrder::WomenThenMen,
        }
    }

    #[test]
    fn the_answer_says_whether_the_schedule_is_live() {
        let live = PublishOutcome {
            status: PublishStatus::Live,
            sessions: 4,
            athletes: 1,
            version: None,
        };
        assert_eq!(
            published_message(&live),
            (
                "Live on MeetCal",
                "4 sessions and 1 athlete are on MeetCal now.".to_owned()
            )
        );
        let pending = PublishOutcome {
            status: PublishStatus::Pending,
            sessions: 1,
            athletes: 17,
            version: None,
        };
        assert_eq!(published_message(&pending).0, "Sent for Review");
    }

    #[test]
    fn a_publish_shows_until_the_schedule_changes() {
        let outcome = PublishOutcome {
            status: PublishStatus::Live,
            sessions: 2,
            athletes: 3,
            version: Some("p2".to_owned()),
        };
        let options = options();
        let work = Work {
            options,
            edits: Vec::new(),
            basis: Basis::default(),
        };
        let published = Phase::Published {
            outcome: outcome.clone(),
            work: work.clone(),
        };
        assert_eq!(published.outcome_for(Some(&work)), Some(&outcome));
        let on_published = Work {
            basis: Basis {
                base: ScheduleBase::Published,
                base_version: None,
            },
            ..work.clone()
        };
        assert_eq!(published.outcome_for(Some(&on_published)), None);
        let edited = Work {
            edits: vec![BuilderEdit::SwapSessions {
                session: 1,
                with_session: 2,
            }],
            ..work.clone()
        };
        assert_eq!(published.outcome_for(Some(&edited)), None);
        let mut longer = work;
        longer.options.session_minutes = 90;
        assert_eq!(published.outcome_for(Some(&longer)), None);
        assert_eq!(published.outcome_for(None), None);
    }

    #[test]
    fn a_live_publish_makes_the_schedule_it_wrote_the_new_base() {
        let live = PublishOutcome {
            status: PublishStatus::Live,
            sessions: 2,
            athletes: 3,
            version: Some("p2".to_owned()),
        };
        let opened = Work {
            options: options(),
            edits: vec![BuilderEdit::SwapSessions {
                session: 1,
                with_session: 2,
            }],
            basis: Basis {
                base: ScheduleBase::Published,
                base_version: Some("p1".to_owned()),
            },
        };
        let from_scratch = Work {
            basis: Basis {
                base: ScheduleBase::Entries,
                base_version: Some("p1".to_owned()),
            },
            ..opened.clone()
        };
        let on_what_went_live = Work {
            options: options(),
            edits: Vec::new(),
            basis: Basis {
                base: ScheduleBase::Published,
                base_version: Some("p2".to_owned()),
            },
        };
        for sent in [&opened, &from_scratch] {
            assert_eq!(after_publish(sent.clone(), &live), on_what_went_live);
        }
        let pending = PublishOutcome {
            status: PublishStatus::Pending,
            ..live
        };
        let first_publish = Work {
            basis: Basis::default(),
            ..opened.clone()
        };
        for sent in [opened, first_publish] {
            assert_eq!(after_publish(sent.clone(), &pending), sent);
        }
    }
}
