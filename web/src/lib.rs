#![recursion_limit = "256"]

pub mod app;
pub mod auth;
pub mod components;
#[cfg(test)]
#[path = "../../cli/src/fuzz_config.rs"]
mod fuzz_config;
pub mod pages;
pub mod utils;
