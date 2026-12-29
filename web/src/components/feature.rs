use leptos::prelude::*;

#[component]
pub fn FeatureSection(title: &'static str, subtitle: &'static str) -> impl IntoView {
    view! {
        <div class="home-feature">
            <h3>{title}</h3>
            <p>{subtitle}</p>
        </div>

    }
}
