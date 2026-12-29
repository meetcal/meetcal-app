use leptos::prelude::*;

pub const APP_STORE_URL: &str = "https://apps.apple.com/us/app/meetcal/id6741133286";
pub const PLAY_STORE_URL: &str =
    "https://play.google.com/store/apps/details?id=com.memohnsen.meetcal";

#[component]
pub fn StoreLinks() -> impl IntoView {
    view! {
        <div class="store-links" role="group" aria-label="Download the MeetCal mobile app">
            <a class="store-link store-link-primary" href=APP_STORE_URL>
                <span>"Download for iOS"</span>
            </a>
            <a class="store-link store-link-secondary" href=PLAY_STORE_URL>
                <span>"Download for Android"</span>
            </a>
        </div>
    }
}
