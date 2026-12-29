pub mod catalog;

use crate::utils::url::address;
use catalog::{Access, DATA_HOME, DATA_PAGES, DataPageLink, RESULTS};
use leptos::prelude::use_context;

pub const SCHEDULE_BUILDER_PATH: &str = "/schedule-builder";
pub const PRICING_PATH: &str = "/pricing";
pub const RANKINGS_GUIDE_PATH: &str = "/weightlifting-rankings";
pub const RECORDS_GUIDE_PATH: &str = "/weightlifting-records";
pub const MEETS_GUIDE_PATH: &str = "/weightlifting-meets";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WasmApp {
    Site,
    ScheduleBuilder,
}

impl WasmApp {
    pub fn serving(path: &str) -> Self {
        if path == SCHEDULE_BUILDER_PATH {
            Self::ScheduleBuilder
        } else {
            Self::Site
        }
    }

    pub fn link_rel(self, href: &str) -> Option<&'static str> {
        let path = href.split(['?', '#']).next().unwrap_or_default();
        let leaves_this_app = path.starts_with('/') && Self::serving(path) != self;
        leaves_this_app.then_some("external")
    }
}

pub fn link_rel(href: &str) -> Option<&'static str> {
    use_context::<WasmApp>()
        .unwrap_or(WasmApp::Site)
        .link_rel(href)
}

pub const SIGNED_IN_ROUTES: [&str; 2] = ["/link", "/submit-meet"];

pub fn route_needs_sign_in(path: &str) -> bool {
    SIGNED_IN_ROUTES.contains(&path)
        || DATA_PAGES
            .iter()
            .chain([&DATA_HOME])
            .any(|page| page.path == path && page.access == Access::Subscription)
}

pub fn opened_route_needs_sign_in() -> bool {
    web_sys::window()
        .and_then(|window| window.location().pathname().ok())
        .is_some_and(|path| route_needs_sign_in(&path))
}

pub(crate) fn page_url(page: DataPageLink, params: &[(&str, &str)]) -> String {
    address(page.path, params)
}

pub(crate) fn results_url(athlete: &str) -> String {
    page_url(RESULTS, &[("athlete", athlete)])
}

pub(crate) fn lifter_url(athlete: &str, lifter: &str) -> String {
    page_url(RESULTS, &[("athlete", athlete), ("lifter", lifter)])
}

pub(crate) fn member_url(athlete: &str, membership: &str) -> String {
    page_url(RESULTS, &[("athlete", athlete), ("membership", membership)])
}

pub(crate) fn other_results_url(athlete: &str) -> String {
    page_url(RESULTS, &[("athlete", athlete), ("other", "1")])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_schedule_builder_path_is_served_by_its_own_app() {
        assert_eq!(
            WasmApp::serving("/schedule-builder"),
            WasmApp::ScheduleBuilder
        );
        for path in ["/", "/records", "/schedule-builder/extra", "/wrapped"] {
            assert_eq!(WasmApp::serving(path), WasmApp::Site, "{path}");
        }
    }

    #[test]
    fn a_link_into_the_other_app_loads_a_whole_page() {
        assert_eq!(
            WasmApp::Site.link_rel("/schedule-builder"),
            Some("external")
        );
        assert_eq!(
            WasmApp::Site.link_rel("/schedule-builder?meet=Open"),
            Some("external")
        );
        assert_eq!(WasmApp::Site.link_rel("/records"), None);
        assert_eq!(WasmApp::ScheduleBuilder.link_rel("/schedule-builder"), None);
        assert_eq!(
            WasmApp::ScheduleBuilder.link_rel("/schedule-builder?meet=Open"),
            None
        );
        assert_eq!(WasmApp::ScheduleBuilder.link_rel("/"), Some("external"));
        assert_eq!(
            WasmApp::ScheduleBuilder.link_rel("/privacy"),
            Some("external")
        );
        for app in [WasmApp::Site, WasmApp::ScheduleBuilder] {
            assert_eq!(app.link_rel("mailto:maddisen@meetcal.app"), None);
            assert_eq!(app.link_rel("https://atlas.meetcal.app/"), None);
        }
    }

    #[test]
    fn only_routes_that_need_an_account_load_clerk_for_a_visitor_without_a_session() {
        for path in [
            "/records",
            "/comp-data",
            "/meet-center",
            "/link",
            "/submit-meet",
        ] {
            assert!(route_needs_sign_in(path), "{path}");
        }
        for path in [
            "/",
            "/features",
            PRICING_PATH,
            RANKINGS_GUIDE_PATH,
            RECORDS_GUIDE_PATH,
            MEETS_GUIDE_PATH,
            "/privacy",
            "/terms",
            "/wrapped",
            "/subscription",
            "/missing",
        ] {
            assert!(!route_needs_sign_in(path), "{path}");
        }
    }

    #[test]
    fn an_athletes_results_link_is_built_like_every_other_page_address() {
        assert_eq!(
            results_url("  O'Neil & José "),
            address("/results", &[("athlete", "O'Neil & José")])
        );
        assert_eq!(
            results_url("O'Neil & José"),
            "/results?athlete=O%27Neil%20%26%20Jos%C3%A9"
        );
    }

    #[test]
    fn a_lifters_links_name_the_lifter_or_the_membership_beside_the_name() {
        assert_eq!(
            lifter_url("Taylor Johnson", "20730"),
            "/results?athlete=Taylor%20Johnson&lifter=20730"
        );
        assert_eq!(
            member_url("Taylor Johnson", "555"),
            "/results?athlete=Taylor%20Johnson&membership=555"
        );
        assert_eq!(
            other_results_url("Taylor Johnson"),
            "/results?athlete=Taylor%20Johnson&other=1"
        );
    }
}
