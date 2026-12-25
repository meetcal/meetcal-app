use crate::utils::{text::slug, url::address};

macro_rules! atlas_origin {
    () => {
        "https://atlas.meetcal.app"
    };
}

macro_rules! utm_source {
    () => {
        "meetcal"
    };
}

const ATLAS_ORIGIN: &str = atlas_origin!();
const UTM_SOURCE: &str = utm_source!();
pub const ATLAS_HEADER_URL: &str = concat!(
    atlas_origin!(),
    "/?utm_source=",
    utm_source!(),
    "&utm_medium=web_header"
);
pub const ATLAS_HOOK_ACTION: &str = "Start Free";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtlasHook {
    Coach,
    Meet,
}

impl AtlasHook {
    pub fn campaign(self) -> &'static str {
        match self {
            Self::Coach => "atlas_coach_free",
            Self::Meet => "atlas_meet_coach_free",
        }
    }

    pub fn lead(self) -> &'static str {
        match self {
            Self::Coach => "Coaching athletes at this meet? Program their peak in Atlas.",
            Self::Meet => "Coaching athletes for this meet? Plan their meet prep in Atlas.",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtlasSurface {
    MeetPage,
    CoachView,
}

impl AtlasSurface {
    pub fn medium(self) -> &'static str {
        match self {
            Self::MeetPage => "web_meet_page",
            Self::CoachView => "web_coach_view",
        }
    }

    pub fn hook(self) -> AtlasHook {
        match self {
            Self::MeetPage => AtlasHook::Meet,
            Self::CoachView => AtlasHook::Coach,
        }
    }
}

pub fn atlas_hook_url(surface: AtlasSurface, meet: &str) -> String {
    let hook = surface.hook();
    let content = slug(meet);
    address(
        &format!("{ATLAS_ORIGIN}/start"),
        &[
            ("plan", "free"),
            ("utm_source", UTM_SOURCE),
            ("utm_medium", surface.medium()),
            ("utm_campaign", hook.campaign()),
            ("utm_content", content.as_str()),
        ],
    )
}

#[cfg(test)]
pub(crate) mod shared {
    use serde::Deserialize;
    use std::collections::HashMap;

    #[derive(Deserialize)]
    pub(crate) struct HookCopy {
        pub(crate) lead: String,
        pub(crate) action: String,
    }

    #[derive(Deserialize)]
    pub(crate) struct SlugCase {
        pub(crate) name: String,
        pub(crate) slug: String,
    }

    #[derive(Deserialize)]
    pub(crate) struct LinkCase {
        pub(crate) hook: String,
        pub(crate) medium: String,
        pub(crate) meet: Option<String>,
        pub(crate) url: String,
    }

    #[derive(Deserialize)]
    pub(crate) struct Cases {
        pub(crate) copy: HashMap<String, HookCopy>,
        pub(crate) slugs: Vec<SlugCase>,
        pub(crate) links: Vec<LinkCase>,
    }

    pub(crate) fn cases() -> Cases {
        serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../fixtures/atlas-links.json"
        )))
        .expect("fixtures/atlas-links.json parses")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SURFACES: [AtlasSurface; 2] = [AtlasSurface::MeetPage, AtlasSurface::CoachView];

    fn hook_name(hook: AtlasHook) -> &'static str {
        match hook {
            AtlasHook::Coach => "coach",
            AtlasHook::Meet => "meet",
        }
    }

    #[test]
    fn hook_links_match_the_app() {
        let cases = shared::cases();
        for surface in SURFACES {
            let surface_cases: Vec<_> = cases
                .links
                .iter()
                .filter(|case| case.medium == surface.medium())
                .collect();
            assert!(!surface_cases.is_empty(), "no shared case for {surface:?}");
            for case in surface_cases {
                assert_eq!(case.hook, hook_name(surface.hook()));
                let meet = case.meet.as_deref().unwrap_or_default();
                assert_eq!(atlas_hook_url(surface, meet), case.url);
            }
        }
    }

    #[test]
    fn hook_copy_matches_the_app() {
        let cases = shared::cases();
        for surface in SURFACES {
            let hook = surface.hook();
            let Some(copy) = cases.copy.get(hook_name(hook)) else {
                panic!("no shared copy for {hook:?}");
            };
            assert_eq!(hook.lead(), copy.lead);
            assert_eq!(ATLAS_HOOK_ACTION, copy.action);
        }
    }

    #[test]
    fn header_link_matches_the_shared_case() {
        let cases = shared::cases();
        let header: Vec<_> = cases
            .links
            .iter()
            .filter(|case| case.medium == "web_header")
            .collect();
        assert_eq!(header.len(), 1);
        for case in header {
            assert_eq!(ATLAS_HEADER_URL, case.url);
        }
    }
}
