pub const WEB_ACCESS: &str = "Competition data needs a MeetCal sign-in and a subscription. Athlete Wrapped and Schedule Builder are free.";
pub const CURRENCY: &str = "USD";
pub const MANAGED_IN_THE_APP: &str =
    "Subscriptions are created and managed only in the mobile app.";

const IOS: &str = "iPhone and iPad";
const ANDROID: &str = "Android";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    pub label: &'static str,
    pub price: &'static str,
    pub billed: &'static str,
    pub billing_months: Option<u32>,
    pub available_on: &'static str,
}

pub const PLANS: [Plan; 5] = [
    Plan {
        label: "Free",
        price: "0",
        billed: "No charge",
        billing_months: None,
        available_on: "iOS and Android",
    },
    Plan {
        label: "Monthly",
        price: "6",
        billed: "Every month",
        billing_months: Some(1),
        available_on: IOS,
    },
    Plan {
        label: "Yearly",
        price: "48",
        billed: "Every year",
        billing_months: Some(12),
        available_on: IOS,
    },
    Plan {
        label: "Quarterly",
        price: "7.99",
        billed: "Every 3 months",
        billing_months: Some(3),
        available_on: ANDROID,
    },
    Plan {
        label: "Yearly",
        price: "24.99",
        billed: "Every year",
        billing_months: Some(12),
        available_on: ANDROID,
    },
];
