use leptos::prelude::*;
use leptos_router::components::A;

use crate::components::store_links::{APP_STORE_URL, PLAY_STORE_URL};
use crate::routes::{
    MEETS_GUIDE_PATH, PRICING_PATH, RANKINGS_GUIDE_PATH, RECORDS_GUIDE_PATH, link_rel,
};

use crate::utils::organization::LEGAL_NAME;

#[component]
pub fn Footer() -> impl IntoView {
    let copyright_year = crate::utils::page::copyright_year().to_string();

    view! {
        <footer class="site-footer">
            <h2>"Ready to Transform Your Competition Experience?"</h2>
            <div class="footer-ctas">
                <a class="footer-cta" href=APP_STORE_URL>"Download for iOS"</a>
                <a class="footer-cta footer-cta-secondary" href=PLAY_STORE_URL>
                    "Download for Android"
                </a>
            </div>

            <nav class="footer-explore" aria-label="Explore MeetCal">
                <A href=PRICING_PATH attr:rel=link_rel(PRICING_PATH)>"Plans and Prices"</A>
                <A href=RANKINGS_GUIDE_PATH attr:rel=link_rel(RANKINGS_GUIDE_PATH)>"Rankings Explained"</A>
                <A href=RECORDS_GUIDE_PATH attr:rel=link_rel(RECORDS_GUIDE_PATH)>"Records Explained"</A>
                <A href=MEETS_GUIDE_PATH attr:rel=link_rel(MEETS_GUIDE_PATH)>"Meets Explained"</A>
            </nav>
            <p>"© " {copyright_year} " " {LEGAL_NAME} ". All rights reserved."</p>
            <nav class="footer-legal" aria-label="Legal">
                <A href="/privacy" attr:rel=link_rel("/privacy")>"Privacy Policy"</A>
                <A href="/terms" attr:rel=link_rel("/terms")>"Terms of Use"</A>
            </nav>
        </footer>
    }
}
