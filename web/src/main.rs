#![recursion_limit = "256"]

use leptos::prelude::*;
use meetcal_web::{
    app::SiteRoutes, auth::provide_auth, components::subscription_gate::provide_access,
    routes::opened_route_needs_sign_in, utils::api::forget_kept_for_user,
};

fn main() {
    leptos::mount::mount_to_body(App)
}

#[component]
fn App() -> impl IntoView {
    provide_auth(opened_route_needs_sign_in(), forget_kept_for_user);
    provide_access();

    view! { <SiteRoutes /> }
}
