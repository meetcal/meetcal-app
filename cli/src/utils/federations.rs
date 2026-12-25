pub(crate) const HIDDEN_FEDERATIONS: &[&str] = &["BWL", "WCH"];

pub(crate) fn is_hidden_federation(federation: &str) -> bool {
    HIDDEN_FEDERATIONS
        .iter()
        .any(|hidden| federation.trim().eq_ignore_ascii_case(hidden))
}
