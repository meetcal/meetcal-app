use crate::utils::atlas::{ATLAS_HOOK_ACTION, AtlasSurface, atlas_hook_url};
use leptos::prelude::*;

#[component]
pub fn AtlasHook(surface: AtlasSurface, meet: String) -> impl IntoView {
    (!meet.trim().is_empty()).then(|| {
        let hook = surface.hook();
        view! {
            <p class="atlas-hook">
                {hook.lead()}
                " "
                <a href=atlas_hook_url(surface, &meet) target="_blank" rel="noopener">
                    {ATLAS_HOOK_ACTION}
                </a>
            </p>
        }
    })
}
