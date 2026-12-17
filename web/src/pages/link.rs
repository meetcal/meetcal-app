use crate::auth::{AuthContext, AuthState};
use crate::components::signed_in::SignedInOnly;
use crate::utils::api::{self, DeviceLoginOutcome, PendingDeviceLogin};
use leptos::prelude::*;
use leptos::task::spawn_local;
use leptos_router::components::A;
use leptos_router::hooks::{use_navigate, use_query_map};

pub const USER_CODE_LENGTH: usize = 8;
const USER_CODE_GROUP: usize = 4;

const MAX_DEVICE_NAME_CHARS: usize = 60;

pub fn format_user_code(input: &str) -> String {
    let mut code = String::with_capacity(USER_CODE_LENGTH + 1);
    let characters = input
        .chars()
        .filter(char::is_ascii_alphabetic)
        .map(|character| character.to_ascii_uppercase())
        .take(USER_CODE_LENGTH);
    for (index, character) in characters.enumerate() {
        if index == USER_CODE_GROUP {
            code.push('-');
        }
        code.push(character);
    }
    code
}

pub fn complete_user_code(input: &str) -> Option<String> {
    let characters = input.chars().filter(char::is_ascii_alphabetic).count();
    (characters == USER_CODE_LENGTH).then(|| format_user_code(input))
}

fn formatted_caret(typed: &str, caret: usize) -> usize {
    let before = char::decode_utf16(typed.encode_utf16().take(caret))
        .filter_map(Result::ok)
        .filter(char::is_ascii_alphabetic)
        .count()
        .min(USER_CODE_LENGTH);
    if before > USER_CODE_GROUP {
        before + 1
    } else {
        before
    }
}

pub fn link_url(code: &str) -> String {
    format!("/link?code={code}")
}

fn requested_ago(created_at: f64, now: f64) -> String {
    let minutes = ((now - created_at) / 60_000.0).floor();
    if minutes < 1.0 {
        return "just now".to_owned();
    }
    let (count, unit) = if minutes < 60.0 {
        (minutes, "minute")
    } else if minutes < 48.0 * 60.0 {
        ((minutes / 60.0).floor(), "hour")
    } else {
        ((minutes / (24.0 * 60.0)).floor(), "day")
    };
    let plural = if count == 1.0 { "" } else { "s" };
    format!("{count} {unit}{plural} ago")
}

fn display_device_name(name: &str) -> String {
    let name = name
        .split(|character: char| character.is_whitespace() || character.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if name.is_empty() {
        return "Unnamed device".to_owned();
    }
    if name.chars().count() <= MAX_DEVICE_NAME_CHARS {
        return name;
    }
    let mut shortened = name
        .chars()
        .take(MAX_DEVICE_NAME_CHARS - 1)
        .collect::<String>();
    shortened.push('…');
    shortened
}

#[component]
pub fn LinkPage() -> impl IntoView {
    let auth = expect_context::<AuthContext>();
    let query = use_query_map();
    let connector = Memo::new(move |_| query.with(|params| params.get("connector")));
    let typed = Memo::new(move |_| query.with(|params| params.get("code").unwrap_or_default()));
    let code = Memo::new(move |_| complete_user_code(&typed.get()));

    view! {
        <div class="access-page">
            {move || if let Some(request) = connector.get() {
                let request = StoredValue::new(request);
                view! {
                    <section class="access-card">
                        <SignedInOnly eyebrow="MeetCal MCP" sign_in_prompt=|| view! { "Sign in to manage access to MeetCal reports." }>
                            <ConnectorAccess request=request.get_value() />
                        </SignedInOnly>
                    </section>
                }.into_any()
            } else {
                view! {
            <section class="access-card">
                <SignedInOnly
                    eyebrow="MeetCal CLI"
                    sign_in_prompt=|| view! { "Sign in to your MeetCal account to approve " <code>"meetcal login"</code> "." }
                >
                    {move || match code.get() {
                        Some(code) => view! { <ApproveCode code /> }.into_any(),
                        None => view! {
                            <CodeEntry initial=format_user_code(&typed.get_untracked()) />
                        }.into_any(),
                    }}
                </SignedInOnly>
            </section>
            {move || matches!(auth.state.get(), AuthState::SignedIn(_)).then(|| view! { <RevokeCliLogins /> })}
                }.into_any()
            }}
        </div>
    }
}

fn revoked_message(ended: u64) -> String {
    match ended {
        0 => "No computers were signed in with meetcal login.".to_owned(),
        1 => "Signed out 1 CLI login.".to_owned(),
        _ => format!("Signed out {ended} CLI logins."),
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Revoke {
    Idle,
    Confirming,
    Working,
    Done(u64),
    Failed(String),
}

#[component]
fn RevokeCliLogins() -> impl IntoView {
    let state = RwSignal::new(Revoke::Idle);
    let revoke = move || {
        state.set(Revoke::Working);
        spawn_local(async move {
            let next = match api::revoke_all_cli_logins().await {
                Ok(ended) => Revoke::Done(ended),
                Err(error) => Revoke::Failed(error.to_string()),
            };
            state.try_set(next);
        });
    };

    view! {
        <section class="link-revoke" aria-label="CLI logins">
            {move || match state.get() {
                Revoke::Idle => view! {
                    <button class="link-revoke-button" type="button" on:click=move |_| state.set(Revoke::Confirming)>
                        "Sign out all CLI logins"
                    </button>
                }.into_any(),
                Revoke::Confirming | Revoke::Working => {
                    let working = state.get_untracked() == Revoke::Working;
                    view! {
                        <p>"Sign out every computer signed in with " <code>"meetcal login"</code> "?"</p>
                        <div class="link-revoke-actions">
                            <button class="link-revoke-button link-revoke-confirm" type="button" disabled=working on:click=move |_| revoke()>
                                {if working { "Signing out…" } else { "Sign out all" }}
                            </button>
                            <button class="link-revoke-button" type="button" disabled=working on:click=move |_| state.set(Revoke::Idle)>
                                "Cancel"
                            </button>
                        </div>
                    }.into_any()
                }
                Revoke::Done(ended) => view! {
                    <p role="status">{revoked_message(ended)}</p>
                }.into_any(),
                Revoke::Failed(message) => view! {
                    <div role="alert">
                        <p class="access-inline-error">{message}</p>
                        <button class="link-revoke-button" type="button" on:click=move |_| revoke()>"Try again"</button>
                    </div>
                }.into_any(),
            }}
        </section>
    }
}

#[component]
fn CodeEntry(initial: String) -> impl IntoView {
    let navigate = use_navigate();
    let (value, set_value) = signal(initial);
    let (incomplete, set_incomplete) = signal(false);

    view! {
        <div class="access-heading">
            <p class="data-eyebrow">"MeetCal CLI"</p>
            <h1>"Enter your code"</h1>
            <p>"Type the code " <code>"meetcal login"</code> " shows in your terminal."</p>
        </div>
        <form
            class="link-code-form"
            novalidate=true
            on:submit=move |event| {
                event.prevent_default();
                match complete_user_code(&value.get_untracked()) {
                    Some(code) => navigate(&link_url(&code), Default::default()),
                    None => set_incomplete.set(true),
                }
            }
        >
            <label for="link-code">"Code"</label>
            <input
                id="link-code"
                class="link-code-input"
                type="text"
                autocomplete="off"
                autocapitalize="characters"
                spellcheck="false"
                placeholder="ABCD-EFGH"
                aria-describedby="link-code-help"
                aria-invalid=move || incomplete.get().then_some("true")
                prop:value=value
                on:input=move |event| {
                    let input = event_target::<web_sys::HtmlInputElement>(&event);
                    let typed = input.value();
                    let formatted = format_user_code(&typed);
                    if formatted != typed {
                        let caret = input
                            .selection_start()
                            .ok()
                            .flatten()
                            .map_or(formatted.len(), |caret| {
                                formatted_caret(&typed, caret as usize)
                            });
                        input.set_value(&formatted);
                        let caret = caret as u32;
                        let _ = input.set_selection_range(caret, caret);
                    }
                    set_value.set(formatted);
                    set_incomplete.set(false);
                }
            />
            {move || if incomplete.get() {
                view! {
                    <p id="link-code-help" class="access-inline-error" role="alert">
                        "Enter all 8 letters of the code."
                    </p>
                }.into_any()
            } else {
                view! { <p id="link-code-help" class="link-code-help">"8 letters, like ABCD-EFGH."</p> }.into_any()
            }}
            <button class="access-button" type="submit">"Continue"</button>
        </form>
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Step {
    Looking,
    Pending,
    Approving,
    Denying,
    Approved,
    Denied,
    Gone { after_deny: bool },
    Failed { message: String, retry: Action },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Describe,
    Approve,
    Deny,
}

fn step_after(action: Action, result: Result<DeviceLoginOutcome, String>) -> Step {
    match (action, result) {
        (_, Err(message)) => Step::Failed {
            message,
            retry: action,
        },
        (Action::Approve, Ok(DeviceLoginOutcome::Done)) => Step::Approved,
        (Action::Deny, Ok(DeviceLoginOutcome::Done)) => Step::Denied,
        (Action::Describe, Ok(DeviceLoginOutcome::Done)) => Step::Pending,
        (_, Ok(DeviceLoginOutcome::Gone)) => Step::Gone {
            after_deny: action == Action::Deny,
        },
    }
}

#[component]
fn ApproveCode(code: String) -> impl IntoView {
    let step = RwSignal::new(Step::Looking);
    let login = RwSignal::new(None::<PendingDeviceLogin>);
    let code = StoredValue::new(code);

    let run = move |action: Action| {
        step.set(match action {
            Action::Describe => Step::Looking,
            Action::Approve => Step::Approving,
            Action::Deny => Step::Denying,
        });
        let code = code.get_value();
        spawn_local(async move {
            let result = match action {
                Action::Describe => api::describe_device_login(&code).await.map(|found| {
                    let outcome = if found.is_some() {
                        DeviceLoginOutcome::Done
                    } else {
                        DeviceLoginOutcome::Gone
                    };
                    login.try_set(found);
                    outcome
                }),
                Action::Approve => api::approve_device_login(&code).await,
                Action::Deny => api::deny_device_login(&code).await,
            };
            step.try_set(step_after(
                action,
                result.map_err(|error| error.to_string()),
            ));
        });
    };
    run(Action::Describe);

    view! {
        {move || match step.get() {
            Step::Looking => view! {
                <div class="access-status" role="status" aria-live="polite">
                    <span class="access-spinner" aria-hidden="true"></span>
                    <h1>"Looking up your code"</h1>
                    <p><code>{code.get_value()}</code></p>
                </div>
            }.into_any(),
            current @ (Step::Pending | Step::Approving | Step::Denying) => {
                let busy = current != Step::Pending;
                let approving = current == Step::Approving;
                let denying = current == Step::Denying;
                let (device, ago) = login.with_untracked(|login| {
                    login.as_ref().map_or_else(
                        || ("Unnamed device".to_owned(), "just now".to_owned()),
                        |login| (
                            display_device_name(&login.device_name),
                            requested_ago(login.created_at, js_sys::Date::now()),
                        ),
                    )
                });
                view! {
                    <div class="access-heading">
                        <p class="data-eyebrow">"MeetCal CLI"</p>
                        <h1>"Sign in the MeetCal CLI?"</h1>
                        <p>"A device is asking to sign in to your MeetCal account."</p>
                    </div>
                    <dl class="link-details">
                        <div>
                            <dt>"Device"</dt>
                            <dd>
                                "“"<span class="link-device">{device}</span>"”"
                                <small class="link-device-note">"The name the device gave itself"</small>
                            </dd>
                        </div>
                        <div><dt>"Code"</dt><dd><code>{code.get_value()}</code></dd></div>
                        <div><dt>"Requested"</dt><dd>{ago}</dd></div>
                    </dl>
                    <div class="link-warning" role="note">
                        <strong>"Only approve if you just ran " <code>"meetcal login"</code> " yourself"</strong>
                        " and this code matches your terminal. The device chose its own name. If someone sent you this link, tap Deny."
                    </div>
                    <div class="link-actions" aria-busy=move || busy.then_some("true")>
                        <button class="access-button" type="button" disabled=busy on:click=move |_| run(Action::Approve)>
                            {if approving { "Approving…" } else { "Approve" }}
                        </button>
                        <button class="access-button access-button-secondary" type="button" disabled=busy on:click=move |_| run(Action::Deny)>
                            {if denying { "Denying…" } else { "Deny" }}
                        </button>
                    </div>
                }.into_any()
            }
            Step::Approved => view! {
                <div class="access-status link-result" role="status" aria-live="polite">
                    <span class="link-result-icon" aria-hidden="true">"✓"</span>
                    <h1>"CLI signed in"</h1>
                    <p>"Done — you can return to your terminal."</p>
                </div>
            }.into_any(),
            Step::Denied => view! {
                <div class="access-status link-result" role="status" aria-live="polite">
                    <h1>"Request denied"</h1>
                    <p>"That device was not signed in. You can close this page."</p>
                </div>
            }.into_any(),
            Step::Gone { after_deny: false } => view! {
                <div class="access-status link-result" role="status" aria-live="polite">
                    <h1>"Code expired"</h1>
                    <p>"This code has expired or was already used. Run " <code>"meetcal login"</code> " again."</p>
                    <A href="/link" attr:class="access-button access-button-secondary">"Enter another code"</A>
                </div>
            }.into_any(),
            Step::Gone { after_deny: true } => view! {
                <div class="access-status link-result" role="status" aria-live="polite">
                    <h1>"Code expired"</h1>
                    <p>"This code has expired or was already used, so it could not be denied."</p>
                    <p>"If a computer you don’t recognise is signed in, sign out all CLI logins below."</p>
                </div>
            }.into_any(),
            Step::Failed { message, retry } => view! {
                <div class="access-status access-error" role="alert">
                    <h1>"Something went wrong"</h1>
                    <p>{message}</p>
                    <button class="access-button" type="button" on:click=move |_| run(retry)>
                        "Try again"
                    </button>
                </div>
            }.into_any(),
        }}
    }
}

const CONNECTOR_EXPIRED: &str = "This request has expired. Reconnect from your app.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ConnectorAction {
    Describe,
    Allow,
    Deny,
    Revoke,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ConnectorOutcome {
    Found,
    Expired,
    Returning,
    NotReturned,
    Revoked,
}

#[derive(Clone, Debug, PartialEq)]
enum Connection {
    Checking,
    Asking,
    Deciding,
    Finished(&'static str),
    Failed {
        message: String,
        retry: ConnectorAction,
    },
}

fn connection_after(
    action: ConnectorAction,
    result: Result<ConnectorOutcome, String>,
) -> Connection {
    match result {
        Err(message) => Connection::Failed {
            message,
            retry: action,
        },
        Ok(ConnectorOutcome::Found) => Connection::Asking,
        Ok(ConnectorOutcome::Expired) => Connection::Finished(CONNECTOR_EXPIRED),
        Ok(ConnectorOutcome::Returning) => Connection::Finished("Returning to your app…"),
        Ok(ConnectorOutcome::NotReturned) => {
            Connection::Finished("Reconnect from your app to try again.")
        }
        Ok(ConnectorOutcome::Revoked) => {
            Connection::Finished("All MCP connections have been revoked.")
        }
    }
}

#[component]
fn ConnectorAccess(request: String) -> impl IntoView {
    let manage = request == "manage";
    let request = StoredValue::new(request);
    let client = RwSignal::new(None::<api::Connector>);
    let step = RwSignal::new(if manage {
        Connection::Asking
    } else {
        Connection::Checking
    });

    let run = move |action: ConnectorAction| {
        step.set(if action == ConnectorAction::Describe {
            Connection::Checking
        } else {
            Connection::Deciding
        });
        let id = request.get_value();
        spawn_local(async move {
            let result = match action {
                ConnectorAction::Describe => api::connector(&id).await.map(|found| {
                    let outcome = if found.is_some() {
                        ConnectorOutcome::Found
                    } else {
                        ConnectorOutcome::Expired
                    };
                    client.try_set(found);
                    outcome
                }),
                ConnectorAction::Revoke => api::revoke_connectors()
                    .await
                    .map(|_| ConnectorOutcome::Revoked),
                ConnectorAction::Allow | ConnectorAction::Deny => {
                    api::decide_connector(&id, action == ConnectorAction::Allow)
                        .await
                        .map(|redirect| {
                            let still_deciding =
                                step.try_get_untracked() == Some(Connection::Deciding);
                            match redirect {
                                Some(url)
                                    if still_deciding
                                        && window().location().replace(&url).is_ok() =>
                                {
                                    ConnectorOutcome::Returning
                                }
                                _ => ConnectorOutcome::NotReturned,
                            }
                        })
                }
            };
            step.try_set(connection_after(
                action,
                result.map_err(|error| error.to_string()),
            ));
        });
    };
    if !manage {
        run(ConnectorAction::Describe);
    }

    view! {
        {move || match step.get() {
            Connection::Checking => view! { <p role="status">"Checking connection…"</p> }.into_any(),
            Connection::Finished(text) => view! { <p role="status">{text}</p> }.into_any(),
            Connection::Failed { message, retry } => view! {
                <div role="alert">
                    <p>{message}</p>
                    <button class="access-button" type="button" on:click=move |_| run(retry)>"Try Again"</button>
                </div>
            }.into_any(),
            current @ (Connection::Asking | Connection::Deciding) => {
                let busy = current == Connection::Deciding;
                if manage {
                    view! {
                        <h1>"Revoke MCP Access?"</h1>
                        <p>"All connected apps will need your permission again."</p>
                        <button class="access-button" type="button" disabled=busy on:click=move |_| run(ConnectorAction::Revoke)>"Revoke All Connections"</button>
                    }.into_any()
                } else {
                    let app = client.get_untracked();
                    view! {
                        <div class="access-heading"><h1>"Connect to MeetCal?"</h1></div>
                        {app.map(|app| view! {
                            <dl class="connector-details">
                                <dt>"App Name Provided by Client"</dt><dd><bdi>{app.name}</bdi></dd>
                                <dt>"Return Address"</dt><dd><bdi>{app.redirect}</bdi></dd>
                            </dl>
                            <div class="connector-permission">
                                "Allow this app to read MeetCal reports, including data available through your subscription, for "{app.days}" days. Only approve a connection you started."
                            </div>
                        })}
                        <div class="link-actions">
                            <button class="access-button" type="button" disabled=busy on:click=move |_| run(ConnectorAction::Allow)>"Allow Access"</button>
                            <button class="access-button access-button-secondary" type="button" disabled=busy on:click=move |_| run(ConnectorAction::Deny)>"Deny"</button>
                        </div>
                    }.into_any()
                }
            }
        }}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: f64 = 60_000.0;

    #[test]
    fn typed_codes_are_uppercased_and_grouped_with_one_dash() {
        assert_eq!(format_user_code(""), "");
        assert_eq!(format_user_code("w"), "W");
        assert_eq!(format_user_code("wxyz"), "WXYZ");
        assert_eq!(format_user_code("wxyzb"), "WXYZ-B");
        assert_eq!(format_user_code("wxyzbcdf"), "WXYZ-BCDF");
        assert_eq!(format_user_code(" wx yz - bc df "), "WXYZ-BCDF");
        assert_eq!(format_user_code("WXYZ-BCDF"), "WXYZ-BCDF");
        assert_eq!(format_user_code("wxyz--bc.df"), "WXYZ-BCDF");
        assert_eq!(format_user_code("WXYZ-BCDFG"), "WXYZ-BCDF");
        assert_eq!(format_user_code("ÄWXYZBCDF"), "WXYZ-BCDF");
        assert_eq!(format_user_code("WXYZ-4821"), "WXYZ");
        assert_eq!(format_user_code("<b>WXYZ</b>"), "BWXY-ZB");
    }

    #[test]
    fn only_a_whole_code_is_complete() {
        assert_eq!(
            complete_user_code("wxyz-bcdf"),
            Some("WXYZ-BCDF".to_owned())
        );
        assert_eq!(
            complete_user_code("WXYZ BCDF"),
            Some("WXYZ-BCDF".to_owned())
        );
        assert_eq!(complete_user_code("wxyzbcdf"), Some("WXYZ-BCDF".to_owned()));
        for partial in ["", "WXYZ", "WXYZ-BCD", "WXYZ-BCDFG", "----", "WXYZ-4821"] {
            assert_eq!(complete_user_code(partial), None, "{partial}");
        }
    }

    #[test]
    fn the_caret_stays_after_the_character_it_followed() {
        assert_eq!(formatted_caret("wxyzb", 5), 6);
        assert_eq!(formatted_caret("wxyz", 4), 4);
        assert_eq!(formatted_caret("WXqYZ-BCDF", 3), 3);
        assert_eq!(formatted_caret("WXYZ-BCqDF", 8), 8);
        assert_eq!(formatted_caret("WX YZ", 3), 2);
        assert_eq!(formatted_caret("WXYZ-BCDFG", 10), 9);
        assert_eq!(formatted_caret("WX4YZ", 3), 2);
        assert_eq!(formatted_caret("ÄWXYZ", 2), 1);
        assert_eq!(formatted_caret("", 0), 0);
    }

    #[test]
    fn signing_out_cli_logins_says_how_many_ended() {
        assert_eq!(
            revoked_message(0),
            "No computers were signed in with meetcal login."
        );
        assert_eq!(revoked_message(1), "Signed out 1 CLI login.");
        assert_eq!(revoked_message(3), "Signed out 3 CLI logins.");
    }

    #[test]
    fn a_code_links_to_its_own_address() {
        assert_eq!(link_url("WXYZ-BCDF"), "/link?code=WXYZ-BCDF");
    }

    #[test]
    fn request_times_read_as_how_long_ago() {
        let now = 1_800_000_000_000.0;
        assert_eq!(requested_ago(now, now), "just now");
        assert_eq!(requested_ago(now - 59_000.0, now), "just now");
        assert_eq!(requested_ago(now + 5.0 * MINUTE, now), "just now");
        assert_eq!(requested_ago(now - MINUTE, now), "1 minute ago");
        assert_eq!(requested_ago(now - 2.5 * MINUTE, now), "2 minutes ago");
        assert_eq!(requested_ago(now - 59.0 * MINUTE, now), "59 minutes ago");
        assert_eq!(requested_ago(now - 60.0 * MINUTE, now), "1 hour ago");
        assert_eq!(requested_ago(now - 150.0 * MINUTE, now), "2 hours ago");
        assert_eq!(
            requested_ago(now - 3.0 * 24.0 * 60.0 * MINUTE, now),
            "3 days ago"
        );
    }

    #[test]
    fn device_names_show_on_one_short_line() {
        assert_eq!(display_device_name("maddisen-laptop"), "maddisen-laptop");
        assert_eq!(
            display_device_name("  Claude Code\n on\tlaptop "),
            "Claude Code on laptop"
        );
        assert_eq!(display_device_name(" \n "), "Unnamed device");
        let long = "x".repeat(200);
        let shown = display_device_name(&long);
        assert_eq!(shown.chars().count(), MAX_DEVICE_NAME_CHARS);
        assert!(shown.ends_with('…'));
        let exact = "y".repeat(MAX_DEVICE_NAME_CHARS);
        assert_eq!(display_device_name(&exact), exact);
    }

    #[test]
    fn each_answer_moves_the_page_on() {
        use DeviceLoginOutcome::{Done, Gone};
        assert_eq!(step_after(Action::Describe, Ok(Done)), Step::Pending);
        assert_eq!(
            step_after(Action::Describe, Ok(Gone)),
            Step::Gone { after_deny: false }
        );
        assert_eq!(step_after(Action::Approve, Ok(Done)), Step::Approved);
        assert_eq!(
            step_after(Action::Approve, Ok(Gone)),
            Step::Gone { after_deny: false }
        );
        assert_eq!(step_after(Action::Deny, Ok(Done)), Step::Denied);
        assert_eq!(
            step_after(Action::Deny, Ok(Gone)),
            Step::Gone { after_deny: true }
        );
        for action in [Action::Describe, Action::Approve, Action::Deny] {
            assert_eq!(
                step_after(action, Err("offline".to_owned())),
                Step::Failed {
                    message: "offline".to_owned(),
                    retry: action
                }
            );
        }
    }

    #[test]
    fn each_connector_answer_moves_the_page_on() {
        use ConnectorOutcome::{Expired, Found, NotReturned, Returning, Revoked};
        assert_eq!(
            connection_after(ConnectorAction::Describe, Ok(Found)),
            Connection::Asking
        );
        assert_eq!(
            connection_after(ConnectorAction::Describe, Ok(Expired)),
            Connection::Finished(CONNECTOR_EXPIRED)
        );
        assert_eq!(
            connection_after(ConnectorAction::Allow, Ok(Returning)),
            Connection::Finished("Returning to your app…")
        );
        assert_eq!(
            connection_after(ConnectorAction::Deny, Ok(NotReturned)),
            Connection::Finished("Reconnect from your app to try again.")
        );
        assert_eq!(
            connection_after(ConnectorAction::Revoke, Ok(Revoked)),
            Connection::Finished("All MCP connections have been revoked.")
        );
        for action in [
            ConnectorAction::Describe,
            ConnectorAction::Allow,
            ConnectorAction::Deny,
            ConnectorAction::Revoke,
        ] {
            assert_eq!(
                connection_after(action, Err("offline".to_owned())),
                Connection::Failed {
                    message: "offline".to_owned(),
                    retry: action
                }
            );
        }
    }
}
