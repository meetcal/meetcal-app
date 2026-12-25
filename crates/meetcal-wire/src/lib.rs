pub mod answers;
pub mod elite;
pub mod envelope;
pub mod format;
pub mod names;
pub mod query;
#[cfg(any(test, feature = "testing"))]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    reason = "only tests build this module, and a failed test panics"
)]
pub mod testing;
pub mod weight_class;
