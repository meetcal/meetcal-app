use leptos::prelude::*;

pub const TERMS_EFFECTIVE_DATE: &str = "December 28, 2026";
pub const PRIVACY_EFFECTIVE_DATE: &str = "December 28, 2026";

pub const TERMS_CHANGE_NOTICE_DAYS: ProposedValue = ProposedValue {
    value: "14",
    confirmed: false,
};

pub const DISCONTINUATION_NOTICE_PERIOD: ProposedValue = ProposedValue {
    value: "NOTICE PERIOD TO BE CONFIRMED",
    confirmed: false,
};

pub struct ProposedValue {
    value: &'static str,
    confirmed: bool,
}

impl ProposedValue {
    #[must_use]
    pub fn shown(&self) -> String {
        if self.confirmed {
            self.value.to_owned()
        } else {
            format!("[{}]", self.value)
        }
    }
}

#[component]
pub fn ContactEmail() -> impl IntoView {
    view! { <a href="mailto:maddisen@meetcal.app">"maddisen@meetcal.app"</a> }
}

#[component]
pub fn LegalContact() -> impl IntoView {
    view! {
        <address>
            "MeetCal LLC"
            <br />
            "4030 Wake Forest Rd Ste 349, Raleigh, NC 27609"
            <br />
            "Email: "
            <ContactEmail />
        </address>

        <p>"Send privacy requests and formal legal notices to this email address or postal address."</p>
    }
}

#[cfg(test)]
mod tests {
    use super::ProposedValue;

    #[test]
    fn a_value_stays_in_brackets_until_it_is_confirmed() {
        let proposed = |confirmed| ProposedValue {
            value: "14",
            confirmed,
        };
        assert_eq!(proposed(false).shown(), "[14]");
        assert_eq!(proposed(true).shown(), "14");
    }
}
