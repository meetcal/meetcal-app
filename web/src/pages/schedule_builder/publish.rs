use super::board::alert_line;
use super::browser::local_date;
use super::models::publication_status_label;
use crate::auth::{AuthContext, AuthState};
use crate::shared::loading::{Load, LoadState, load_error};
use crate::shared::send::{Leaving, Send, SendState};
use crate::shared::ui::DataStatus;
use crate::utils::api::{
    self, Basis, Publications, PublishOutcome, PublishStatus, ScheduleBase, Work,
};
use leptos::prelude::*;

#[derive(Clone, Debug, PartialEq)]
struct Published {
    outcome: PublishOutcome,
    work: Work,
}

impl Published {
    fn outcome_for(&self, work: Option<&Work>) -> Option<&PublishOutcome> {
        (work == Some(&self.work)).then_some(&self.outcome)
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

type ReadyPreview = Signal<Option<(String, Option<f64>)>>;

#[component]
pub(crate) fn PublishPanel(
    meet: String,
    work: Memo<Option<Work>>,
    ready: ReadyPreview,
    on_live: Callback<Work>,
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
                    view! { <SignedInPublish meet=meet.get_value() user work ready on_live in_flight_edits=publishing /> }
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
    ready: ReadyPreview,
    on_live: Callback<Work>,
    in_flight_edits: RwSignal<bool>,
) -> impl IntoView {
    let refreshes = RwSignal::new(0_u64);
    let meet = StoredValue::new(meet);
    let publications = Load::new(
        move || Some((meet.get_value(), user.clone(), refreshes.get())),
        |(meet, _, _): (String, String, u64)| async move { api::schedule_publications(&meet).await },
    );
    let email = RwSignal::new(crate::auth::clerk_primary_email().unwrap_or_default());
    let untouched = move || {
        in_flight_edits.try_set(false);
    };
    on_cleanup(untouched);
    let publish = Send::new(
        move |(sent, expected, reviewed, contact): (Work, Option<f64>, api::Reviewed, String)| async move {
            let contact = (!contact.is_empty()).then_some(contact.as_str());
            let answer =
                api::publish_schedule(&meet.get_value(), &sent, expected, reviewed, contact).await;
            untouched();
            let outcome = answer?;
            let work = after_publish(sent, &outcome);
            if outcome.status == PublishStatus::Live {
                on_live.run(work.clone());
            }
            refreshes.try_update(|count| *count += 1);
            Ok(Published { outcome, work })
        },
        Leaving::Cancel,
    );
    let shown_outcome = Memo::new(move |_| {
        publish.with(|state| match state {
            SendState::Done(published) => {
                work.with(|work| published.outcome_for(work.as_ref()).cloned())
            }
            SendState::Idle | SendState::Sending(_) | SendState::Failed { .. } => None,
        })
    });
    let reviewed = move || {
        let (preview_hash, expected) = ready.get()?;
        publications.with(|state| match state {
            LoadState::Ready(history) => Some((
                expected,
                api::Reviewed {
                    preview_hash,
                    expected_publication: history.publications.first().map(|row| row.id.clone()),
                },
            )),
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
        })
    };
    let send = move || {
        let (Some(work), Some((expected, reviewed))) = (work.get_untracked(), untrack(reviewed))
        else {
            return;
        };
        if untrack(|| publish.is_sending()) {
            return;
        }
        in_flight_edits.set(true);
        publish.ask((
            work,
            expected,
            reviewed,
            email.get_untracked().trim().to_owned(),
        ));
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
                            send();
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
                        {move || alert_line(publish.failure(), "access-inline-error")}
                        <button
                            class="builder-button"
                            type="submit"
                            disabled=move || publish.is_sending() || reviewed().is_none()
                        >
                            {move || if publish.is_sending() { "Publishing…" } else { "Publish" }}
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
        let published = Published {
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
