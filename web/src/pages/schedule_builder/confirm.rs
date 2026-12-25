use leptos::prelude::*;

pub(crate) struct Question {
    pub message_id: &'static str,
    pub title: &'static str,
    pub message: String,
    pub confirm: &'static str,
    pub keep: &'static str,
}

pub(crate) fn confirm_panel(
    question: Question,
    disabled: Signal<bool>,
    on_confirm: Callback<()>,
    on_keep: Callback<()>,
) -> AnyView {
    let keep_button = NodeRef::<leptos::html::Button>::new();
    Effect::new(move || {
        if let Some(button) = keep_button.get() {
            let _ = button.focus();
        }
    });
    view! {
        <div
            class="builder-confirm no-print"
            role="alertdialog"
            aria-label=question.title
            aria-describedby=question.message_id
        >
            <p id=question.message_id>{question.message}</p>
            <div class="builder-confirm-actions">
                <button
                    class="builder-button"
                    type="button"
                    disabled=disabled
                    on:click=move |_| on_confirm.run(())
                >
                    {question.confirm}
                </button>
                <button
                    class="builder-button-quiet"
                    type="button"
                    node_ref=keep_button
                    on:click=move |_| on_keep.run(())
                >
                    {question.keep}
                </button>
            </div>
        </div>
    }
    .into_any()
}
