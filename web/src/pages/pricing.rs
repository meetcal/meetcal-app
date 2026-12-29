use crate::components::guide::{GuideList, GuideSection, GuideSections};
use crate::components::plans::{MANAGED_IN_THE_APP, PLANS};
use crate::components::store_links::{APP_STORE_URL, PLAY_STORE_URL, StoreLinks};
use crate::shared::ui::TableHead;
use leptos::prelude::*;

const HEADERS: &[&str] = &["Membership", "Price", "Billing", "Available On"];

const WHAT_IS_FREE_AND_PAID: [GuideSection; 2] = [
    GuideSection {
        title: "Free Features",
        text: "These need no subscription. Saving sessions, saving schedule drafts, and publishing need a free account.",
        list: GuideList::Points(&[
            "Meet schedules, sessions, and start lists in the mobile app",
            "Saved sessions, synced across your devices",
            "Athlete Wrapped, an athlete’s competition year in numbers",
            "Schedule Builder, free for meet organizers",
        ]),
    },
    GuideSection {
        title: "Subscription Features",
        text: "These need a MeetCal account and a subscription. One subscription covers the app, the website, and the command line tool.",
        list: GuideList::Points(&[
            "Qualifying totals and A and B standards",
            "Meet results and each athlete’s competition history",
            "International and national rankings",
            "National, international, WSO, and adaptive records",
            "Club Dashboard, WSO Dashboard, and WSO Elite",
            "Session reminders, calendar export, and offline data in the app",
        ]),
    },
];

#[component]
pub fn PricingPage() -> impl IntoView {
    view! {
        <section class="data-page">
            <p class="data-eyebrow">"MeetCal Memberships"</p>
            <h1>"Plans and Prices"</h1>
            <p class="data-intro">"MeetCal is free to download and free to follow a meet with. A subscription opens the full competition database."</p>
            <GuideSections sections=&WHAT_IS_FREE_AND_PAID />
            <section class="guide-section">
                <h2>"Current Prices"</h2>
                <p>"The free membership covers every free feature. Each paid membership covers every feature for as long as you subscribe."</p>
                <div class="data-table-wrap" role="region" tabindex="0" aria-label="Current prices">
                    <table class="data-table guide-table">
                        <TableHead headers=HEADERS />
                        <tbody>
                            {PLANS
                                .iter()
                                .map(|plan| view! {
                                    <tr>
                                        <td>{plan.label}</td>
                                        <td>{format!("${}", plan.price)}</td>
                                        <td>{plan.billed}</td>
                                        <td>{plan.available_on}</td>
                                    </tr>
                                })
                                .collect_view()}
                        </tbody>
                    </table>
                </div>
                <p>
                    "These are the US prices the app offers on each platform. Taxes and other currencies can differ. See the listings on the "
                    <a href=APP_STORE_URL>"App Store"</a> " or " <a href=PLAY_STORE_URL>"Google Play"</a>
                    ". The app shows the plans and the final price for your device before you buy."
                </p>
                <p>"Lifetime memberships bought earlier keep working, and you can restore one in the app. Lifetime is not sold to new members at the moment."</p>
            </section>
            <section class="guide-section">
                <h2>"How to Subscribe"</h2>
                <p>{MANAGED_IN_THE_APP} " Download the app, sign in, and open any subscription feature to choose a plan. Then sign in on the website with the same account to use competition data there."</p>
                <StoreLinks />
            </section>
        </section>
    }
}
