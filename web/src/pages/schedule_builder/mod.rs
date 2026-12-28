mod board;
mod browser;
mod changes;
mod confirm;
mod drafts;
mod editor_state;
mod form;
mod models;
mod publish;

use crate::auth::{AuthContext, AuthState};
use crate::components::guide::{GuideList, GuideSection, GuideSections};
use crate::shared::loading::{Load, LoadState, load_error};
use crate::shared::send::{Leaving, Send, SendState};
use crate::shared::ui::{DataStatus, StatusTone};
use crate::utils::api::{
    self, BuilderEdit, BuilderOptions, BuiltSchedule, Defaults, ExportFormat, MeetMatches,
    SavedDraft, ScheduleBase, Work,
};
use crate::utils::error::Result;
use board::{Board, BoardActions, Menu, MenuId, UNDO_BUTTON_ID, alert_line};
use browser::{
    focus_element, local_date_time, now_ms, print_page, read_local_work, remove_local_work,
    save_download, write_local_work,
};
use changes::sport80_panel;
use confirm::{Question, confirm_panel};
use drafts::{SavedSchedules, builder_path};
use editor_state::EditorState;
use form::{BUILD_BUTTON_ID, OptionsPanel};
use leptos::prelude::*;
use leptos_router::components::A;
use leptos_router::hooks::{use_navigate, use_query_map};
use models::{
    DRAFT_WAITS_NOTICE, LocalWork, Newer, SetAside, Start, checked_options, form_of,
    has_unbuilt_changes, is_sport80_link, keep_which_message, match_details, newer_of,
    rebuild_warning, starting_point, unbuilt_message,
};
use publish::PublishPanel;

const HOW_THE_BUILDER_WORKS: [GuideSection; 4] = [
    GuideSection {
        title: "How to Build a Meet Schedule",
        text: "Schedule Builder turns a meet’s Sport80 entries into weigh-ins, sessions, and platforms. It is made for meet organizers.",
        list: GuideList::Steps(&[
            "Paste the meet’s Sport80 link, or search for the meet by name.",
            "Set the first start, platforms, session length, and athletes per platform.",
            "Build the meet’s sessions in one click.",
            "Adjust them: move athletes or weight classes, swap sessions, and edit times.",
            "Export a CSV, Excel, or PDF file, or publish the schedule to MeetCal.",
        ]),
    },
    GuideSection {
        title: "What You Get",
        text: "A schedule with each session’s date, weigh-in, start time, platforms, weight classes, and athletes, ready to post or print.",
        list: GuideList::None,
    },
    GuideSection {
        title: "What You Can Load",
        text: "Use an upcoming USA Weightlifting meet that has a public entry list on Sport80. The meet page and the entry list link both work.",
        list: GuideList::None,
    },
    GuideSection {
        title: "What It Costs",
        text: "Schedule Builder is free for meet organizers. You can build, adjust, and export without an account. Saving drafts to open anywhere and publishing need a free MeetCal sign-in. A meet’s first publish is reviewed before it goes live.",
        list: GuideList::None,
    },
];

#[component]
pub fn ScheduleBuilderPage() -> impl IntoView {
    let query = use_query_map();
    let meet = Memo::new(move |_| {
        query.with(|params| params.get("meet").unwrap_or_default().trim().to_owned())
    });
    let open_menu = RwSignal::new(None::<MenuId>);
    let escape = StoredValue::new_local(None::<WindowListenerHandle>);
    Effect::new(move |_| {
        escape.set_value(Some(window_event_listener(
            leptos::ev::keydown,
            move |event| {
                if event.key() == "Escape" {
                    open_menu.set(None);
                }
            },
        )));
    });
    on_cleanup(move || {
        if let Some(listener) = escape.try_update_value(Option::take).flatten() {
            listener.remove();
        }
    });
    view! {
        <section class="data-page builder-page">
            <div class="builder-intro no-print">
                <h1>"Schedule Builder"</h1>
            </div>
            {move || {
                let meet = meet.get();
                if meet.is_empty() {
                    view! {
                        <LoadForm />
                        <SavedSchedules />
                        <div class="no-print"><GuideSections sections=&HOW_THE_BUILDER_WORKS /></div>
                    }
                        .into_any()
                } else {
                    view! { <Workspace meet open_menu /> }.into_any()
                }
            }}
        </section>
    }
}

#[component]
fn LoadForm() -> impl IntoView {
    let navigate = StoredValue::new_local(use_navigate());
    let typed = RwSignal::new(String::new());
    let untyped = RwSignal::new(None::<String>);
    let load = Send::new(
        move |link: String| async move {
            let loaded = api::load_builder_meet(&link).await?;
            navigate.with_value(|navigate| {
                navigate(&builder_path(&loaded.meet), Default::default());
            });
            Ok(())
        },
        Leaving::Cancel,
    );
    let search = Send::new(
        |query: String| async move {
            let matches = api::search_builder_meets(&query).await?;
            Ok((query, matches))
        },
        Leaving::Cancel,
    );
    let loading = move || load.is_sending();
    let submit = move || {
        if untrack(loading) {
            return;
        }
        let text = typed.get_untracked().trim().to_owned();
        load.reset();
        search.reset();
        untyped.set(
            text.is_empty()
                .then(|| "Type the meet’s name or paste its Sport80 link.".to_owned()),
        );
        if is_sport80_link(&text) {
            load.ask(text);
        } else if !text.is_empty() {
            search.ask(text);
        }
    };
    view! {
        <section class="builder-panel builder-load" aria-labelledby="builder-load-heading">
            <h2 id="builder-load-heading">"Load a Meet"</h2>
            <form
                class="builder-load-form"
                novalidate=true
                aria-busy=move || (loading() || search.is_sending()).then_some("true")
                on:submit=move |event| {
                    event.prevent_default();
                    submit();
                }
            >
                <label class="builder-field builder-load-field">
                    <span>"Sport80 Link or Meet Name"</span>
                    <input
                        class="builder-input"
                        type="text"
                        enterkeyhint="search"
                        autocomplete="off"
                        placeholder="Turkey Cup or https://usaweightlifting.sport80.com/public/events/12345"
                        disabled=loading
                        prop:value=move || typed.get()
                        on:input=move |event| typed.set(event_target_value(&event))
                    />
                </label>
                <button class="builder-button" type="submit" disabled=loading>
                    {move || {
                        if loading() {
                            "Loading…"
                        } else if typed.with(|text| is_sport80_link(text)) {
                            "Load"
                        } else {
                            "Search"
                        }
                    }}
                </button>
            </form>
            <p class="builder-progress" role="status" aria-live="polite">
                {move || {
                    if loading() {
                        "Reading the meet’s entries from Sport80…"
                    } else if search.is_sending() {
                        "Searching Sport80’s upcoming meets…"
                    } else {
                        ""
                    }
                }}
            </p>
            {move || {
                alert_line(
                    untyped.get().or_else(|| load.failure()).or_else(|| search.failure()),
                    "access-inline-error builder-error",
                )
            }}
            {move || {
                search
                    .with(|state| match state {
                        SendState::Done((query, matches)) => {
                            Some(view! {
                                <MeetMatchList
                                    query=query.clone()
                                    matches=matches.clone()
                                    loading=Signal::derive(loading)
                                    on_load=move |link| load.ask(link)
                                />
                            })
                        }
                        SendState::Idle | SendState::Sending(_) | SendState::Failed { .. } => None,
                    })
            }}
        </section>
    }
}

#[component]
fn MeetMatchList(
    query: String,
    matches: MeetMatches,
    loading: Signal<bool>,
    on_load: impl Fn(String) + Copy + 'static,
) -> impl IntoView {
    if matches.results.is_empty() {
        return view! {
            <p class="builder-help builder-matches-empty">
                {format!("No upcoming Sport80 meets match “{query}”.")}
            </p>
        }
        .into_any();
    }
    view! {
        <ul class="builder-list builder-matches" aria-label="Matching Meets">
            {matches
                .results
                .into_iter()
                .map(|found| {
                    let details = match_details(&found);
                    let label = if details.is_empty() {
                        format!("Load {}", found.name)
                    } else {
                        format!("Load {}, {details}", found.name)
                    };
                    view! {
                        <li class="builder-list-row">
                            <span class="builder-match">
                                <span class="builder-match-name">{found.name}</span>
                                <span class="builder-list-meta">{details}</span>
                            </span>
                            {match found.entries_url {
                                Some(link) => {
                                    view! {
                                        <button
                                            class="builder-button-quiet"
                                            type="button"
                                            aria-label=label
                                            disabled=move || loading.get()
                                            on:click=move |_| on_load(link.clone())
                                        >
                                            "Load"
                                        </button>
                                    }
                                        .into_any()
                                }
                                None => {
                                    view! {
                                        <span class="builder-list-meta builder-match-missing">
                                            "No Entry List Yet"
                                        </span>
                                    }
                                        .into_any()
                                }
                            }}
                        </li>
                    }
                })
                .collect_view()}
        </ul>
        {matches
            .truncated
            .then(|| {
                view! {
                    <p class="builder-help builder-matches-more">
                        "Sport80 has more matches than these. Add more of the name to narrow them."
                    </p>
                }
            })}
    }
    .into_any()
}

#[derive(Clone, Debug, PartialEq)]
enum DraftKey {
    SignedOut,
    SignedIn(String),
}

#[derive(Clone, Debug, PartialEq)]
struct Opened {
    defaults: Defaults,
    start: Start,
}

type DraftLoad = Load<DraftKey, api::DraftSnapshot>;

async fn read_draft(meet: String, opened: RwSignal<Option<Opened>>) -> Result<api::DraftSnapshot> {
    let saved = api::builder_draft(&meet).await?;
    let made_on_an_unknown_version = |defaults: &Defaults| {
        saved
            .saved
            .as_ref()
            .is_some_and(|saved| !defaults.fits(&saved.work.basis))
    };
    let known = opened
        .try_get_untracked()
        .flatten()
        .map(|opened| opened.defaults)
        .filter(made_on_an_unknown_version);
    if let Some(known) = known {
        let current = api::builder_defaults(&meet).await?;
        if !made_on_an_unknown_version(&current) {
            opened.try_update_untracked(|opened| {
                if let Some(opened) = opened
                    && opened.defaults.version == known.version
                {
                    opened.defaults = current;
                }
            });
        }
    }
    Ok(saved)
}

#[component]
fn Workspace(meet: String, open_menu: RwSignal<Option<MenuId>>) -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let meet = StoredValue::new(meet);
    let defaults = Load::new(
        move || Some(meet.get_value()),
        |meet: String| async move { api::builder_defaults(&meet).await },
    );
    let opened = RwSignal::new(None::<Opened>);
    let draft = Load::new(
        move || match auth.state.get() {
            AuthState::Loading => None,
            AuthState::SignedIn(user) => Some(DraftKey::SignedIn(user)),
            AuthState::SignedOut | AuthState::ConfigurationError(_) => Some(DraftKey::SignedOut),
        },
        move |key: DraftKey| async move {
            match key {
                DraftKey::SignedIn(_) => read_draft(meet.get_value(), opened).await,
                DraftKey::SignedOut => Ok(api::DraftSnapshot::default()),
            }
        },
    );
    Effect::new(move |_| {
        if opened.with_untracked(Option::is_some) {
            return;
        }
        let Some(defaults) = defaults.with(|state| match state {
            LoadState::Ready(defaults) => Some(defaults.clone()),
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
        }) else {
            return;
        };
        let Some(saved) = draft.with(|state| match state {
            LoadState::Idle | LoadState::Loading => None,
            LoadState::Ready(snapshot) => Some(snapshot.saved.clone()),
            LoadState::Failed(_) => Some(None),
        }) else {
            return;
        };
        let local = read_local_work(&meet.get_value());
        if let (Some(saved), Some(local)) = (&saved, &local)
            && local.work.matches(&saved.work)
        {
            let kept = LocalWork::new(local.work.clone(), &saved.baseline(), local.saved_at);
            write_local_work(&meet.get_value(), &kept);
        }
        let start = starting_point(&defaults, saved, local);
        opened.set(Some(Opened { defaults, start }));
    });
    let open_draft = Callback::new(move |(saved, replaced): (SavedDraft, Option<LocalWork>)| {
        opened.update(|opened| {
            if let Some(opened) = opened {
                opened.start = starting_point(&opened.defaults, Some(saved), replaced);
            }
        });
    });
    view! {
        <Show
            when=move || opened.with(Option::is_some)
            fallback=move || {
                defaults
                    .with(|state| match state {
                        LoadState::Failed(message) => {
                            load_error("the meet", message, move || defaults.retry())
                        }
                        LoadState::Idle | LoadState::Loading | LoadState::Ready(_) => {
                            view! {
                                <DataStatus message="Loading the meet…" tone=StatusTone::Announced />
                            }
                                .into_any()
                        }
                    })
            }
        >
            {move || {
                opened
                    .get()
                    .map(|Opened { defaults, start }| {
                        view! { <Editor defaults start opened draft open_draft open_menu /> }
                    })
            }}
        </Show>
    }
}

#[component]
fn Editor(
    defaults: Defaults,
    start: Start,
    opened: RwSignal<Option<Opened>>,
    draft: DraftLoad,
    open_draft: Callback<(SavedDraft, Option<LocalWork>)>,
    open_menu: RwSignal<Option<MenuId>>,
) -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let notice = start.notice.map(str::to_owned);
    let meet = StoredValue::new(defaults.meet.clone());
    let meet_name = defaults.meet.clone();
    let form = RwSignal::new(form_of(&defaults.options.days, &start.work.options));
    let meet_options = StoredValue::new(defaults.options);
    let sport80_link = defaults.sport80_link;
    let baseline = RwSignal::new(start.baseline.clone());
    let set_aside = StoredValue::new(
        start
            .set_aside
            .clone()
            .map(|kept| (start.work.clone(), kept)),
    );
    let state = RwSignal::new(EditorState::opened(start));
    let work = Memo::new(move |_| state.with(|state| state.work().cloned()));
    let offered_set_aside = move || {
        set_aside
            .get_value()
            .filter(|(opened, _)| work.with(|work| work.as_ref() == Some(opened)))
            .map(|(_, aside)| aside)
    };
    let on_published = Memo::new(move |_| {
        work.with(|work| {
            work.as_ref()
                .is_some_and(|work| work.basis.base == ScheduleBase::Published)
        })
    });
    let checks = RwSignal::new(0_u64);
    let form_error = RwSignal::new(None::<String>);
    let edit_error = RwSignal::new(None::<String>);
    let pending_rebuild = RwSignal::new(None::<BuilderOptions>);

    let on_screen = move || {
        baseline.with(|baseline| {
            work.get()
                .map(|work| LocalWork::new(work, baseline, now_ms()))
        })
    };
    Effect::new(move |previous: Option<Option<Work>>| {
        let current = on_screen();
        if state.with(EditorState::is_rebuilding) {
            return previous.flatten();
        }
        if let (Some(previous), Some(local)) = (&previous, &current)
            && (previous.as_ref() != Some(&local.work)
                || read_local_work(&meet.get_value())
                    .is_some_and(|kept| kept.work.matches(&local.work)))
        {
            let kept = offered_set_aside().map(|aside| aside.browser_copy(local.saved_at));
            write_local_work(&meet.get_value(), kept.as_ref().unwrap_or(local));
        }
        current.map(|local| local.work)
    });

    let preview = Load::new(
        move || work.get().map(|work| (work, checks.get())),
        move |(work, _): (Work, u64)| async move {
            api::builder_preview(&meet.get_value(), &work).await
        },
    );
    let last_board = RwSignal::new(None::<BuiltSchedule>);
    Effect::new(move |_| {
        preview.with(|state| {
            if let LoadState::Ready(schedule) = state {
                last_board.set(Some(schedule.clone()));
            }
        });
    });

    let apply = move |options: BuilderOptions| {
        pending_rebuild.set(None);
        edit_error.set(None);
        state.update(|state| state.apply(options));
    };
    Effect::new(move |_| {
        preview.with(|answer| match answer {
            LoadState::Ready(_) => {
                if state.with_untracked(EditorState::is_rebuilding) {
                    state.update(EditorState::built);
                }
            }
            LoadState::Failed(message) => {
                if state.with_untracked(EditorState::is_rebuilding)
                    && let Some(kept) = state.try_update(EditorState::restore).flatten()
                {
                    form_error.set(Some(unbuilt_message(kept, message)));
                }
            }
            LoadState::Idle | LoadState::Loading => {}
        });
    });
    let publishing = RwSignal::new(false);
    let deciding = RwSignal::new(false);
    let draft_settled = RwSignal::new(false);
    let conflict = RwSignal::new(false);
    let deleted = RwSignal::new(false);
    let save = Send::new(
        move |work: Work| {
            let expected = baseline.with_untracked(|known| known.draft_updated_at);
            let meet = meet.get_value();
            let account = auth.state.get_untracked();
            if let Some(aside) = untrack(offered_set_aside) {
                write_local_work(&meet, &aside.browser_copy(now_ms()));
            }
            async move {
                let updated_at = api::save_builder_draft(&meet, &work, expected).await?;
                if auth.state.try_get_untracked() != Some(account) {
                    return Ok(None);
                }
                let Some(updated_at) = updated_at else {
                    conflict.try_set(true);
                    draft.retry();
                    return Ok(None);
                };
                let saved = SavedDraft { work, updated_at };
                let page_left = baseline.try_set(saved.baseline());
                if let Some(baseline) = page_left
                    && let Some(kept) = read_local_work(&meet)
                    && kept.draft_updated_at == expected
                    && (kept.work.basis.base_version == saved.work.basis.base_version
                        || kept.work.matches(&saved.work))
                {
                    let kept = LocalWork::new(kept.work, &baseline, kept.saved_at);
                    write_local_work(&meet, &kept);
                }
                deleted.try_set(false);
                Ok(Some(saved.work))
            }
        },
        Leaving::Finish,
    );
    Effect::new(move |_| {
        auth.state.track();
        save.reset();
        conflict.set(false);
        deleted.set(false);
    });
    let typed_options_wait_to_be_built = move || {
        let shown = work
            .get()
            .map_or_else(|| meet_options.get_value(), |work| work.options);
        form.with(|form| {
            meet_options.with_value(|meet| has_unbuilt_changes(form, &meet.days, &shown))
        })
    };
    Effect::new(move |_| {
        let answer = draft.with(|state| match state {
            LoadState::Ready(saved) => Some(saved.clone()),
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
        });
        let Some(snapshot) = answer else {
            draft_settled.set(false);
            deciding.set(false);
            return;
        };
        if publishing.get() || draft_settled.get_untracked() {
            return;
        }
        let Some(saved) = snapshot.saved else {
            if matches!(auth.state.get_untracked(), AuthState::SignedIn(_)) {
                let changed =
                    baseline.with_untracked(|known| known.draft_updated_at != snapshot.revision);
                if changed {
                    deleted.set(
                        snapshot.revision.is_some()
                            && (conflict.get_untracked()
                                || baseline
                                    .with_untracked(|known| known.draft_updated_at.is_some())
                                    && work.with_untracked(|work| {
                                        work.as_ref().is_some_and(|work| {
                                            work.basis.base == ScheduleBase::Entries
                                                || !work.edits.is_empty()
                                        })
                                    })),
                    );
                    baseline.update(|known| {
                        known.draft_updated_at = snapshot.revision;
                        known.work = None;
                    });
                }
            }
            conflict.set(false);
            draft_settled.set(true);
            return;
        };
        if conflict.get_untracked() {
            conflict.set(false);
            deleted.set(false);
            draft_settled.set(true);
            deciding.set(true);
            return;
        }
        let set_aside_already = set_aside.with_value(|kept| {
            kept.as_ref()
                .is_some_and(|(_, aside)| aside.draft_seen == Some(saved.updated_at))
        });
        if set_aside_already
            || baseline.with_untracked(|known| known.draft_updated_at == Some(saved.updated_at))
        {
            draft_settled.set(true);
            return;
        }
        let work = on_screen();
        let newer = work.as_ref().map_or(Newer::Draft, |work| {
            opened.with_untracked(|opened| {
                opened.as_ref().map_or(Newer::Draft, |opened| {
                    newer_of(&opened.defaults, &saved, work)
                })
            })
        });
        let opens_draft = newer == Newer::Draft || work.as_ref().is_some_and(|work| !work.unsaved);
        if opens_draft && typed_options_wait_to_be_built() {
            return;
        }
        draft_settled.set(true);
        if opens_draft {
            let replaced = if untrack(offered_set_aside).is_some() {
                read_local_work(&meet.get_value())
            } else {
                work.filter(|work| work.unsaved)
            };
            open_draft.run((saved, replaced));
        } else {
            deciding.set(true);
        }
    });
    let draft_waits = Memo::new(move |_| {
        !draft_settled.get()
            && draft.with(
                |state| matches!(state, LoadState::Ready(snapshot) if snapshot.saved.is_some()),
            )
            && typed_options_wait_to_be_built()
    });
    let on_live = Callback::new(move |live: Work| {
        let aside = untrack(offered_set_aside);
        opened.update_untracked(|opened| {
            if let Some(opened) = opened {
                opened.defaults.publish(&live, work.get_untracked());
                let carried = aside.and_then(|aside| aside.carried_onto(&opened.defaults));
                set_aside.set_value(carried.map(|aside| (live.clone(), aside)));
            }
        });
        baseline.update(|baseline| baseline.work = Some(live.clone()));
        state.update(|state| state.replace(live));
    });
    let draft_known = Signal::derive(move || {
        draft_settled.get()
            && !deciding.get()
            && !conflict.get()
            && draft.with(|state| matches!(state, LoadState::Ready(_)))
    });
    let ready = Signal::derive(move || {
        if !draft_known.get() || save.is_sending() {
            return None;
        }
        preview.with(|state| match state {
            LoadState::Ready(board) => Some((
                board.preview_hash.clone(),
                baseline.with(|known| known.draft_updated_at),
            )),
            LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
        })
    });
    let previewing =
        Signal::derive(move || preview.with(|state| matches!(state, LoadState::Loading)));
    let build = move || {
        if publishing.get_untracked() {
            return;
        }
        let options = match checked_options(&form.get_untracked()) {
            Ok(options) => options,
            Err(message) => {
                form_error.set(Some(message));
                return;
            }
        };
        form_error.set(None);
        if on_published.get_untracked() {
            pending_rebuild.set(Some(options));
            return;
        }
        let (unchanged, edited) = work.with_untracked(|work| {
            work.as_ref().map_or((false, false), |work| {
                (work.options == options, !work.edits.is_empty())
            })
        });
        if unchanged {
            pending_rebuild.set(None);
            preview.retry_failed();
        } else if edited {
            pending_rebuild.set(Some(options));
        } else {
            apply(options);
        }
    };
    let build_label = Memo::new(move |_| {
        if on_published.get() {
            "Rebuild From Scratch"
        } else if work.with(Option::is_none) {
            "Build Schedule"
        } else {
            "Build Again"
        }
    });
    let add_edit = Callback::new(move |edit: BuilderEdit| {
        if publishing.get_untracked() || previewing.get_untracked() {
            return false;
        }
        match state.try_update(|state| state.add_edit(edit)) {
            Some(Ok(())) => {
                edit_error.set(None);
                true
            }
            Some(Err(message)) => {
                edit_error.set(Some(message));
                false
            }
            None => false,
        }
    });
    let actions = BoardActions {
        open_menu,
        add_edit,
        focus_after_edit: RwSignal::new(None),
    };

    view! {
        <div class="builder-meet-head">
            <h2 class="builder-meet-name">{meet_name}</h2>
            <A href="/schedule-builder" attr:class="builder-button-quiet no-print">
                "Load Another Meet"
            </A>
        </div>
        {alert_line(notice, "access-inline-error no-print")}
        {move || {
            (!publishing.get() && !deciding.get())
                .then(offered_set_aside)
                .flatten()
                .map(|SetAside { offered, .. }| {
                    view! {
                        <div class="builder-confirm-actions no-print">
                            <button
                                class="builder-button-quiet"
                                type="button"
                                on:click=move |_| {
                                    form.set(meet_options.with_value(|meet| form_of(&meet.days, &offered.options)));
                                    state.update(|state| state.replace(offered.clone()));
                                    focus_build_button_once_shown();
                                }
                            >
                                "Restore My Edits"
                            </button>
                        </div>
                    }
                })
        }}
        {move || alert_line(deleted.get().then(|| "The saved draft was deleted. Your edits are still here. Save Draft creates a new copy.".to_owned()), "access-inline-error no-print")}
        {move || {
            alert_line(
                draft_waits.get().then(|| DRAFT_WAITS_NOTICE.to_owned()),
                "access-inline-error no-print",
            )
        }}
        {move || {
            draft
                .with(|state| match state {
                    LoadState::Failed(message) => {
                        Some(
                            view! {
                                <div class="no-print">
                                    {load_error(
                                        "your saved draft",
                                        message,
                                        move || draft.retry(),
                                    )}
                                </div>
                            },
                        )
                    }
                    LoadState::Idle | LoadState::Loading | LoadState::Ready(_) => None,
                })
        }}
        {move || {
            deciding
                .get()
                .then(|| draft.with(|state| match state {
                    LoadState::Ready(snapshot) => snapshot.saved.clone(),
                    LoadState::Idle | LoadState::Loading | LoadState::Failed(_) => None,
                }))
                .flatten()
                .map(|saved| {
                    let message = keep_which_message(&local_date_time(saved.updated_at));
                    let baseline_if_kept = saved.baseline();
                    confirm_panel(
                        Question {
                            message_id: "builder-keep-message",
                            title: "Which Schedule Do You Want to Keep?",
                            message,
                            confirm: "Open Saved Draft",
                            keep: "Keep This Schedule",
                        },
                        Signal::stored(false),
                        Callback::new(move |()| {
                            let meet = meet.get_value();
                            let kept = read_local_work(&meet).map(|kept| kept.work);
                            if kept == work.get_untracked() {
                                remove_local_work(&meet);
                            }
                            open_draft.run((saved.clone(), None));
                            focus_build_button_once_shown();
                        }),
                        Callback::new(move |()| {
                            baseline.set(baseline_if_kept.clone());
                            deciding.set(false);
                            focus_build_button_once_shown();
                        }),
                    )
                })
        }}
        <div class="builder-editing" inert=deciding>
            <OptionsPanel
                form
                on_build=move |()| build()
                build_label
                busy=publishing
                error=Signal::derive(move || form_error.get())
            />
            {move || {
                pending_rebuild
                    .get()
                    .map(|options| {
                        let count = work.with_untracked(|work| {
                            work.as_ref().map_or(0, |work| work.edits.len())
                        });
                        let published = on_published.get_untracked();
                        let options = StoredValue::new(options);
                        let message_id = "builder-rebuild-message";
                        let message = rebuild_warning(published, count);
                        let keep = "Keep Editing";
                        let question = if published {
                            Question {
                                message_id,
                                title: "Rebuild From Scratch?",
                                message,
                                confirm: "Rebuild From Scratch",
                                keep,
                            }
                        } else {
                            Question {
                                message_id,
                                title: "Discard Your Edits?",
                                message,
                                confirm: "Discard Edits and Build",
                                keep,
                            }
                        };
                        confirm_panel(
                            question,
                            publishing.into(),
                            Callback::new(move |()| {
                                if publishing.get_untracked() {
                                    return;
                                }
                                apply(options.get_value());
                                focus_element(BUILD_BUTTON_ID);
                            }),
                            Callback::new(move |()| {
                                pending_rebuild.set(None);
                                focus_element(BUILD_BUTTON_ID);
                            }),
                        )
                    })
            }}
            {move || {
                on_published
                    .get()
                    .then(|| {
                        sport80_panel(
                            last_board,
                            Signal::derive(move || {
                                work.with(|work| {
                                    work.as_ref()
                                        .map(|work| work.options.platforms.clone())
                                        .unwrap_or_default()
                                })
                            }),
                            sport80_link.clone(),
                            checks,
                            Signal::derive(move || publishing.get() || previewing.get()),
                            actions,
                        )
                    })
            }}
            <Show when=move || work.with(Option::is_some)>
                <section class="builder-sessions" aria-labelledby="builder-sessions-heading">
                    <div class="builder-sessions-head">
                        <h2 id="builder-sessions-heading">"Sessions"</h2>
                        <p class="builder-totals">
                            {move || {
                                last_board
                                    .with(|board| {
                                        board
                                            .as_ref()
                                            .map(|board| {
                                                format!(
                                                    "{} Athletes · {} Sessions",
                                                    board.athletes,
                                                    board.sessions.len(),
                                                )
                                            })
                                    })
                            }}
                        </p>
                    </div>
                    <Toolbar meet work undo=Callback::new(move |()| state.update(EditorState::undo)) save draft_known publishing open_menu />
                    {move || alert_line(edit_error.get(), "access-inline-error no-print")}
                    {move || {
                        let options = work
                            .get_untracked()
                            .map_or_else(|| meet_options.get_value(), |work| work.options);
                        preview
                            .with(|state| match state {
                                LoadState::Loading => {
                                    match last_board.get_untracked() {
                                        Some(schedule) => {
                                            view! {
                                                <Warnings schedule=schedule.clone() />
                                                <Board schedule options busy=true actions />
                                            }
                                                .into_any()
                                        }
                                        None => {
                                            view! {
                                                <DataStatus message="Building the schedule…" tone=StatusTone::Announced />
                                            }
                                                .into_any()
                                        }
                                    }
                                }
                                LoadState::Failed(message) => {
                                    load_error("the schedule", message, move || preview.retry())
                                }
                                LoadState::Idle => ().into_any(),
                                LoadState::Ready(schedule) => {
                                    view! {
                                        <Warnings schedule=schedule.clone() />
                                        <Board
                                            schedule=schedule.clone()
                                            options
                                            busy=publishing.get()
                                            actions
                                        />
                                    }
                                        .into_any()
                                }
                            })
                    }}
                </section>
                <PublishPanel
                    meet=meet.get_value()
                    work
                    ready
                    on_live
                    publishing
                />
            </Show>
        </div>
        {move || {
            matches!(auth.state.get(), AuthState::SignedOut)
                .then(|| {
                    view! {
                        <p class="builder-help no-print">
                            "This browser keeps your schedule. "
                            <button
                                class="builder-link-button"
                                type="button"
                                on:click=move |_| auth.open_sign_in()
                            >
                                "Sign In"
                            </button> " to save a draft you can open anywhere."
                        </p>
                    }
                })
        }}
    }
}

fn focus_build_button_once_shown() {
    request_animation_frame(|| {
        focus_element(BUILD_BUTTON_ID);
    });
}

#[component]
fn Warnings(schedule: BuiltSchedule) -> impl IntoView {
    (!schedule.warnings.is_empty()).then(|| {
        view! {
            <ul class="builder-warnings" aria-label="Warnings">
                {schedule
                    .warnings
                    .into_iter()
                    .map(|warning| view! { <li data-code=warning.code>{warning.message}</li> })
                    .collect_view()}
            </ul>
        }
    })
}

const EXPORT_BUTTON_ID: &str = "builder-export";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExportChoice {
    Csv,
    Excel,
    Pdf,
}

impl ExportChoice {
    const ALL: [Self; 3] = [Self::Csv, Self::Excel, Self::Pdf];

    fn label(self) -> &'static str {
        match self {
            Self::Csv => "CSV",
            Self::Excel => "Excel",
            Self::Pdf => "PDF",
        }
    }

    fn file_format(self) -> Option<ExportFormat> {
        match self {
            Self::Csv => Some(ExportFormat::Csv),
            Self::Excel => Some(ExportFormat::Xlsx),
            Self::Pdf => None,
        }
    }
}

fn preparing_label(format: ExportFormat) -> &'static str {
    match format {
        ExportFormat::Csv => "Preparing the CSV…",
        ExportFormat::Xlsx => "Preparing the Excel workbook…",
    }
}

#[component]
fn Toolbar(
    meet: StoredValue<String>,
    work: Memo<Option<Work>>,
    undo: Callback<()>,
    save: Send<Work, Option<Work>>,
    draft_known: Signal<bool>,
    publishing: RwSignal<bool>,
    open_menu: RwSignal<Option<MenuId>>,
) -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let export = Send::new(
        move |(work, format): (Work, ExportFormat)| async move {
            let file = api::builder_export(&meet.get_value(), &work, format).await?;
            save_download(&file)
        },
        Leaving::Finish,
    );
    let is_saved = Memo::new(move |_| {
        save.with(|state| match state {
            SendState::Done(saved) => saved.is_some() && work.with(|work| work == saved),
            SendState::Idle | SendState::Sending(_) | SendState::Failed { .. } => false,
        })
    });
    let preparing = move || {
        export.with(|state| match state {
            SendState::Sending((_, format)) => Some(preparing_label(*format)),
            SendState::Idle | SendState::Failed { .. } | SendState::Done(()) => None,
        })
    };
    view! {
        <div class="builder-toolbar no-print" role="toolbar" aria-label="Schedule actions">
            <button
                id=UNDO_BUTTON_ID
                class="builder-button-quiet"
                type="button"
                disabled=move || {
                    publishing.get()
                        || work.with(|work| work.as_ref().is_none_or(|work| work.edits.is_empty()))
                }
                on:click=move |_| undo.run(())
            >
                "Undo"
            </button>
            {move || {
                matches!(auth.state.get(), AuthState::SignedIn(_))
                    .then(|| {
                        view! {
                            <button
                                class="builder-button-quiet"
                                type="button"
                                disabled=move || {
                                    is_saved.get() || !draft_known.get() || save.is_sending() || publishing.get()
                                }
                                on:click=move |_| {
                                    if draft_known.get_untracked()
                                        && !publishing.get_untracked()
                                        && !untrack(|| save.is_sending())
                                        && let Some(work) = work.get_untracked()
                                    {
                                        save.ask(work);
                                    }
                                }
                            >
                                {move || {
                                    if save.is_sending() {
                                        "Saving…"
                                    } else if is_saved.get() {
                                        "Saved"
                                    } else {
                                        "Save Draft"
                                    }
                                }}
                            </button>
                        }
                    })
            }}
            <span class="builder-toolbar-spacer"></span>
            <span class="builder-toolbar-status" role="status">
                {preparing}
            </span>
            <div class="builder-export">
                <Menu
                    id=MenuId::Export
                    open_menu
                    trigger_id=EXPORT_BUTTON_ID
                    label="Export"
                    title="Export"
                    button_class="builder-button-quiet"
                >
                    {move || {
                        ExportChoice::ALL
                            .into_iter()
                            .map(|choice| {
                                view! {
                                    <li>
                                        <button
                                            type="button"
                                            class="builder-menu-item"
                                            disabled=move || {
                                                choice.file_format().is_some()
                                                    && export.is_sending()
                                            }
                                            on:click=move |_| {
                                                open_menu.set(None);
                                                focus_element(EXPORT_BUTTON_ID);
                                                match choice.file_format() {
                                                    Some(format) => {
                                                        if let Some(work) = work.get_untracked() {
                                                            export.ask((work, format));
                                                        }
                                                    }
                                                    None => print_page(),
                                                }
                                            }
                                        >
                                            {choice.label()}
                                        </button>
                                    </li>
                                }
                            })
                            .collect_view()
                    }}
                </Menu>
            </div>
        </div>
        {move || alert_line(export.failure(), "access-inline-error no-print")}
        {move || alert_line(save.failure(), "access-inline-error no-print")}
    }
}
