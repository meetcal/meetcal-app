use crate::utils::atlas::{ATLAS_HOOK_ACTION, AtlasSurface, atlas_hook_url};
use crate::utils::text::slug;
use leptos::prelude::*;

#[component]
pub fn AtlasHook(surface: AtlasSurface, meet: String) -> impl IntoView {
    (!meet.trim().is_empty()).then(|| {
        let hook = surface.hook();
        let meet_slug = slug(&meet);
        let utm_content = (!meet_slug.is_empty()).then_some(meet_slug);
        view! {
            <p class="atlas-hook">
                {hook.lead()}
                " "
                <a
                    href=atlas_hook_url(surface, &meet)
                    target="_blank"
                    rel="noopener"
                    data-ph-capture-attribute-utm_medium=surface.medium()
                    data-ph-capture-attribute-utm_campaign=hook.campaign()
                    data-ph-capture-attribute-utm_content=utm_content
                >
                    {ATLAS_HOOK_ACTION}
                </a>
            </p>
        }
    })
}
