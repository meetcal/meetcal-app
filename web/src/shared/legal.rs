use crate::utils::organization::{CONTACT_EMAIL, LEGAL_NAME, contact_link};
use leptos::prelude::*;

pub const TERMS_EFFECTIVE_DATE: &str = "December 28, 2026";
pub const PRIVACY_EFFECTIVE_DATE: &str = "December 28, 2026";

pub const TERMS_CHANGE_NOTICE_DAYS: &str = "14";
pub const DISCONTINUATION_NOTICE_DAYS: &str = "30";

#[component]
pub fn ContactEmail() -> impl IntoView {
    view! { <a href=contact_link()>{CONTACT_EMAIL}</a> }
}

#[component]
pub fn LegalContact() -> impl IntoView {
    view! {
        <address>
            {LEGAL_NAME}
            <br />
            "4030 Wake Forest Rd Ste 349, Raleigh, NC 27609"
            <br />
            "Email: "
            <ContactEmail />
        </address>

        <p>"Send privacy requests and formal legal notices to this email address or postal address."</p>
    }
}
