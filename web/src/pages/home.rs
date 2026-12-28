use crate::components::feature::FeatureSection;
use crate::components::store_links::{APP_STORE_URL, PLAY_STORE_URL, StoreLinks};
use crate::routes::PRICING_PATH;
use crate::shared::send::{Leaving, Send};
use crate::utils::error::Error;
use leptos::{html, prelude::*};
use leptos_router::components::A;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;

#[component]
pub fn Home() -> impl IntoView {
    view! {
        <HeroSection />
        <DownloadSection />
        <InteractionSection />
        <BodySection />
        <ReviewsSection />
        <HighlightSection />
    }
}

#[component]
pub fn HeroSection() -> impl IntoView {
    view! {
        <section class="hero-section" aria-labelledby="hero-title">
            <p class="hero-eyebrow">"Olympic Weightlifting, Organized"</p>
            <h1 id="hero-title">"Your Competition Schedule, Simplified"</h1>
            <p class="hero-copy">"MeetCal transforms complex Olympic weightlifting competition schedules into a clear experience for athletes, coaches, and spectators."</p>
        </section>
    }
}

#[component]
pub fn DownloadSection() -> impl IntoView {
    view! {
        <section class="download-section" aria-labelledby="download-title">
            <div class="download-copy">
                <p class="section-eyebrow">"MeetCal for Mobile"</p>
                <h2 id="download-title">"Take Meet Day with You"</h2>
                <p>"Save sessions, follow your club, and be ready for anything"</p>
            </div>
            <StoreLinks />
        </section>
    }
}

#[component]
pub fn InteractionSection() -> impl IntoView {
    view! {
        <section class="interaction-section" aria-labelledby="interaction-title">
            <div class="interaction-heading">
                <p class="section-eyebrow">"MeetCal, Your Way"</p>
                <h2 id="interaction-title">"Three Ways to Interact with MeetCal"</h2>
                <p>"Use the experience that fits the moment, from the competition floor to deeper data exploration."</p>
            </div>

            <div class="interaction-grid">
                <article class="interaction-card">
                    <div class="interaction-card-number" aria-hidden="true">"01"</div>
                    <p class="interaction-label">"The app"</p>
                    <h3>"Stay Ready on Meet Day"</h3>
                    <p>"Browse schedules, save sessions, and follow athletes or teams from your phone or tablet."</p>
                    <div class="interaction-links">
                        <a class="interaction-link" href=APP_STORE_URL>"Get It for iPhone or iPad" <span aria-hidden="true">"→"</span></a>
                        <a class="interaction-link" href=PLAY_STORE_URL>"Get It for Android" <span aria-hidden="true">"→"</span></a>
                    </div>
                </article>

                <article class="interaction-card interaction-card-cli">
                    <div class="interaction-card-number" aria-hidden="true">"02"</div>
                    <p class="interaction-label">"The CLI"</p>
                    <h3>"Work Directly with the Data"</h3>
                    <p>"Search and explore the full MeetCal database from USAW and USAMW without leaving your terminal."</p>
                    <div class="cli-install-options">
                        <CopyCommand label="Homebrew" command=HOMEBREW_INSTALL />
                        <CopyCommand label="Cargo" command=CARGO_INSTALL />
                    </div>
                </article>

                <article class="interaction-card">
                    <div class="interaction-card-number" aria-hidden="true">"03"</div>
                    <p class="interaction-label">"The web"</p>
                    <h3>"Explore from Any Browser"</h3>
                    <p>"Look up qualifying totals, standards, results, rankings, and records with nothing to install."</p>
                    <p>"Competition data needs a MeetCal sign-in and a subscription. Athlete Wrapped and Schedule Builder are free."</p>
                    <div class="interaction-links">
                        <A href="/comp-data" attr:class="interaction-link">"Explore Competition Data" <span aria-hidden="true">"→"</span></A>
                        <A href=PRICING_PATH attr:class="interaction-link">"See Plans and Prices" <span aria-hidden="true">"→"</span></A>
                    </div>
                </article>
            </div>
        </section>
    }
}

const HOMEBREW_INSTALL: &str = "brew tap meetcal/tap && brew install meetcal";
const CARGO_INSTALL: &str = "cargo install --locked --git https://github.com/meetcal/meetcal-app.git --tag cli-v4.2.0 meetcal";

fn start_copy(text: &str) -> Result<js_sys::Promise, JsValue> {
    let window = web_sys::window().ok_or(JsValue::NULL)?;
    let clipboard = js_sys::Reflect::get(&window.navigator(), &"clipboard".into())?
        .dyn_into::<web_sys::Clipboard>()?;
    Ok(clipboard.write_text(text))
}

fn select_text(element: &web_sys::Element) {
    if let Some(selection) = web_sys::window().and_then(|window| window.get_selection().ok()?) {
        let _ = selection.select_all_children(element);
    }
}

#[component]
fn CopyCommand(label: &'static str, command: &'static str) -> impl IntoView {
    let (copied, set_copied) = signal(false);
    let shown_command = NodeRef::<html::Code>::new();
    let copies = StoredValue::new(0_u32);
    let copy = Send::new(
        move |copy: Option<js_sys::Promise>| async move {
            set_copied.set(false);
            copies.update_value(|count| *count += 1);
            let this_copy = copies.get_value();
            let is_copied = match copy {
                Some(copy) => JsFuture::from(copy).await.is_ok(),
                None => false,
            };
            if !is_copied {
                if let Some(shown) = shown_command.get_untracked() {
                    select_text(&shown);
                }
                return Err(Error::new("the browser refused the copy"));
            }
            set_copied.try_set(true);
            leptos::leptos_dom::helpers::set_timeout(
                move || {
                    if copies.try_get_value() == Some(this_copy) {
                        set_copied.try_set(false);
                    }
                },
                std::time::Duration::from_millis(1800),
            );
            Ok(())
        },
        Leaving::Cancel,
    );

    view! {
        <div class="cli-command">
            <span class="cli-command-label">{label}</span>
            <div class="cli-command-box">
                <code node_ref=shown_command>{command}</code>
                <button
                    class="copy-command-button"
                    type="button"
                    aria-label=move || if copied.get() {
                        format!("{label} install command copied")
                    } else {
                        format!("Copy {label} install command")
                    }
                    on:click=move |_| copy.ask(start_copy(command).ok())
                >
                    <svg
                        class=move || if copied.get() { "copy-icon is-hidden" } else { "copy-icon" }
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                    >
                        <rect x="9" y="9" width="11" height="11" rx="2"></rect>
                        <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"></path>
                    </svg>
                    <svg
                        class=move || if copied.get() { "check-icon" } else { "check-icon is-hidden" }
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                    >
                        <path d="m5 12 4 4L19 6"></path>
                    </svg>
                </button>
            </div>
        </div>
    }
}

#[component]
pub fn BodySection() -> impl IntoView {
    view! {
        <h2>"Everything You Need to Stay on Track"</h2>

        <FeatureSection title="Simple Schedule View" subtitle="Access your competition schedule instantly without opening a single PDF." />

        <FeatureSection title="Save to Calendar" subtitle="Save sessions within the app or to your calendar to always know where to be." />

        <FeatureSection title="Track Your Team" subtitle="Keep tabs on all your athletes and teams in one place." />

        <FeatureSection title="Smart Filtering" subtitle="Filter by weight class, platform, or club to find exactly what you need." />

        <FeatureSection title="Cross-Platform" subtitle="Available on both iOS and Android, supporting both mobile and tablets." />
    }
}

#[component]
pub fn ReviewsSection() -> impl IntoView {
    let reviews = [
        (
            "So useful for athlete and coach!",
            "This app really has it all and has gotten better with every update.",
            "pandora user music lover",
        ),
        (
            "This is going to be a lifesaver",
            "Athlete forget to tell you when they're lifting? Easy!",
            "briddreamr",
        ),
        (
            "Should be mandatory for all USAW coaches.",
            "As long as I have this app on my phone, I will set all my athletes up for incredible days.",
            "BrittanyRucker",
        ),
        (
            "Filling a much-needed gap in USAW's event experience",
            "Can't thank him enough for the ease this provides during national meets.",
            "Jacobpennerweightlifting",
        ),
    ];

    view! {
        <section class="reviews-section" aria-labelledby="reviews-heading">
            <p class="reviews-eyebrow">"App Store Reviews"</p>
            <h2 id="reviews-heading">"Trusted on Meet Day"</h2>
            <div class="review-grid">
                {reviews.iter().map(|(title, quote, author)| view! {
                    <figure class="review-card">
                        <div class="review-stars" role="img" aria-label="5 out of 5 stars">"5.0"</div>
                        <blockquote>"\"" {*quote} "\""</blockquote>
                        <figcaption>
                            <strong>{*title}</strong>
                            <span>{*author}</span>
                        </figcaption>
                    </figure>
                }).collect_view()}
            </div>
        </section>
    }
}

const SCREENSHOTS: [&str; 10] = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];
const SCREENSHOT_WIDTH: u32 = 220;
const SCREENSHOT_HEIGHT: u32 = 478;

fn screenshot_src(screenshot: &str) -> String {
    format!("/images/{screenshot}.webp")
}

#[component]
pub fn HighlightSection() -> impl IntoView {
    let (paused, set_paused) = signal(false);
    let screenshot_set = move || {
        SCREENSHOTS
            .iter()
            .map(|screenshot| {
                view! {
                    <img
                        src=screenshot_src(screenshot)
                        alt=""
                        width=SCREENSHOT_WIDTH
                        height=SCREENSHOT_HEIGHT
                        loading="lazy"
                        decoding="async"
                    />
                }
            })
            .collect_view()
    };

    view! {
        <section class="highlight-section">
            <div class="highlight-copy">
                <p class="highlight-eyebrow">"Built for Meet Day"</p>
                <h2>"Throw Out the PDFs"</h2>
                <p>"Experience MeetCal's intuitive interface designed for athletes, coaches, and spectators."</p>
            </div>
            <div
                class="screenshot-marquee"
                class:is-paused=move || paused.get()
                role="img"
                aria-label="A scrolling preview of MeetCal app screens"
            >
                <div class="screenshot-track">
                    <div class="screenshot-set">{screenshot_set()}</div>
                    <div class="screenshot-set" aria-hidden="true">{screenshot_set()}</div>
                </div>
            </div>
            <button
                class="marquee-toggle"
                type="button"
                aria-pressed=move || if paused.get() { "true" } else { "false" }
                on:click=move |_| set_paused.update(|paused| *paused = !*paused)
            >
                {move || if paused.get() { "Play Preview" } else { "Pause Preview" }}
            </button>
        </section>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_install_commands_match_the_cli_readme() {
        let readme = include_str!("../../../cli/README.md");
        for command in HOMEBREW_INSTALL.split(" && ").chain([CARGO_INSTALL]) {
            assert!(
                readme.lines().any(|line| line == command),
                "cli/README.md doesn't give `{command}`"
            );
        }
    }

    #[test]
    fn screenshots_are_the_small_webp_exports() {
        for screenshot in SCREENSHOTS {
            let src = screenshot_src(screenshot);
            let path = format!("{}/public{src}", env!("CARGO_MANIFEST_DIR"));
            let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
            assert!(bytes.len() < 60_000, "{path} is {} bytes", bytes.len());
        }
    }

    #[test]
    fn screenshot_size_keeps_the_exports_aspect_ratio() {
        assert_eq!(SCREENSHOT_WIDTH * 2, 440);
        assert!((SCREENSHOT_HEIGHT * 2).abs_diff(957) <= 1);
    }

    #[test]
    fn header_logo_is_an_icon_sized_export() {
        let path = format!("{}/public/images/logo.webp", env!("CARGO_MANIFEST_DIR"));
        let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
        assert!(bytes.len() < 20_000, "{path} is {} bytes", bytes.len());
    }
}
