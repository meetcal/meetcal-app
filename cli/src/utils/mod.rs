pub mod access;
pub mod athletes;
pub mod backend;
pub mod bests;
pub mod cache;
pub(crate) mod cell;
pub(crate) mod comparison;
pub mod connections;
pub mod credentials;
pub mod device_login;
pub mod dirs;
pub(crate) mod federations;
pub mod filters;
pub(crate) mod folding;
pub mod format;
pub mod groups;
pub mod make_rate;
pub mod meet_names;
pub mod names;
pub mod output;
pub mod progress;
pub mod releases;
pub mod retry;
pub mod stats;
pub mod transport;
pub mod update_notice;
pub mod upgrade;
pub(crate) mod weight_class;
pub mod wrapped;

#[cfg(test)]
mod tests {
    #[test]
    fn a_lower_module_never_imports_the_one_built_on_it() {
        for (module, source, refused) in [
            ("transport.rs", include_str!("transport.rs"), "backend"),
            ("stats.rs", include_str!("stats.rs"), "format"),
        ] {
            let code = source.split("#[cfg(test)]").next().unwrap_or_default();
            assert!(
                !code.contains(&format!("{refused}::"))
                    && !code.contains(&format!("utils::{refused}")),
                "utils/{module} reads utils::{refused}, which is built on it: move what they share \
                 into {module} or a module of its own"
            );
        }
    }
}
