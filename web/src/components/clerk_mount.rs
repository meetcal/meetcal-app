use leptos::prelude::*;
use web_sys::HtmlElement;

#[component]
pub(crate) fn ClerkMount(
    class: &'static str,
    mount: fn(&HtmlElement),
    unmount: fn(&HtmlElement),
) -> impl IntoView {
    let container = NodeRef::<leptos::html::Div>::new();

    Effect::new(move |_| {
        if let Some(element) = container.get() {
            mount(&element);
        }
    });
    on_cleanup(move || {
        if let Some(element) = container.get_untracked() {
            unmount(&element);
        }
    });

    view! { <div class=class node_ref=container></div> }
}
