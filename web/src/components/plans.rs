pub const CURRENCY: &str = "USD";
pub const MANAGED_IN_THE_APP: &str =
    "Subscriptions are created and managed only in the mobile app.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    pub label: &'static str,
    pub price: &'static str,
    pub billed: &'static str,
    pub billing_months: Option<u32>,
    pub includes: &'static str,
}

pub const PLANS: [Plan; 3] = [
    Plan {
        label: "Free",
        price: "0",
        billed: "No charge",
        billing_months: None,
        includes: "Every free feature above",
    },
    Plan {
        label: "Quarterly",
        price: "8",
        billed: "Every 3 months",
        billing_months: Some(3),
        includes: "Every feature, for as long as you subscribe",
    },
    Plan {
        label: "Lifetime",
        price: "75",
        billed: "One payment",
        billing_months: None,
        includes: "Every feature, with nothing to renew",
    },
];
