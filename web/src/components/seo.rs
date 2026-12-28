use crate::routes::catalog::{Access, DATA_HOME, DATA_PAGES, DataPageLink};
use crate::routes::{
    MEETS_GUIDE_PATH, PRICING_PATH, RANKINGS_GUIDE_PATH, RECORDS_GUIDE_PATH, SCHEDULE_BUILDER_PATH,
};
use leptos::prelude::*;
use leptos_router::hooks::use_location;

pub(crate) const SITE_URL: &str = "https://www.meetcal.app";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PageMetadata {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub indexable: bool,
    pub canonical: bool,
}

pub const MARKETING_PAGES: [&str; 8] = [
    "/",
    "/features",
    PRICING_PATH,
    RANKINGS_GUIDE_PATH,
    RECORDS_GUIDE_PATH,
    MEETS_GUIDE_PATH,
    "/privacy",
    "/terms",
];

const APP_PAGES: [&str; 4] = [
    "/subscription",
    "/link",
    "/submit-meet",
    SCHEDULE_BUILDER_PATH,
];

pub fn shell_paths() -> impl Iterator<Item = &'static str> {
    MARKETING_PAGES
        .into_iter()
        .chain(APP_PAGES)
        .chain([DATA_HOME.path])
        .chain(DATA_PAGES.iter().map(|page| page.path))
}

pub fn metadata_for_path(path: &str) -> PageMetadata {
    if let Some(page) = DATA_PAGES
        .iter()
        .chain([&DATA_HOME])
        .find(|page| page.path == path)
    {
        return data_page_metadata(page);
    }

    match path {
        "/" => PageMetadata {
            name: "Home",
            title: "MeetCal: Weightlifting Meet Schedules & Competition Data",
            description: "Explore Olympic weightlifting meet schedules, start lists, rankings, records, and competition tools with MeetCal.",
            indexable: true,
            canonical: true,
        },
        "/features" => PageMetadata {
            name: "Features",
            title: "MeetCal Features: Schedules, Start Lists & Rankings",
            description: "See how MeetCal helps athletes, coaches, and fans navigate weightlifting schedules, start lists, rankings, reminders, and meet-day details.",
            indexable: true,
            canonical: true,
        },
        PRICING_PATH => PageMetadata {
            name: "Plans and Prices",
            title: "MeetCal Plans and Prices: Free and Paid Features",
            description: "See which MeetCal features are free, which need a subscription, and what the free, quarterly, and lifetime memberships cost.",
            indexable: true,
            canonical: true,
        },
        RANKINGS_GUIDE_PATH => PageMetadata {
            name: "Rankings Explained",
            title: "Weightlifting Rankings Explained by MeetCal",
            description: "Learn how international and national weightlifting rankings work, what percent of the A standard means, and how to read a ranking table.",
            indexable: true,
            canonical: true,
        },
        RECORDS_GUIDE_PATH => PageMetadata {
            name: "Records Explained",
            title: "Weightlifting Records Explained by MeetCal",
            description: "Learn how weightlifting records are kept for the snatch, clean and jerk, and total, from state organizations to international records.",
            indexable: true,
            canonical: true,
        },
        MEETS_GUIDE_PATH => PageMetadata {
            name: "Meets Explained",
            title: "Weightlifting Meets Explained by MeetCal",
            description: "Learn how a weightlifting meet runs: sessions, platforms, weigh-ins, start lists, attempts, and how results are read.",
            indexable: true,
            canonical: true,
        },
        "/privacy" => PageMetadata {
            name: "Privacy Policy",
            title: "Privacy Policy for the MeetCal Apps and Website",
            description: "Learn how MeetCal collects, uses, shares, and protects information across its apps, website, and related services.",
            indexable: true,
            canonical: true,
        },
        "/terms" => PageMetadata {
            name: "Terms of Use",
            title: "Terms of Use for the MeetCal Apps and Website",
            description: "Read the terms that apply when using the MeetCal apps, website, competition data, and related services.",
            indexable: true,
            canonical: true,
        },
        "/subscription" => PageMetadata {
            name: "Subscription",
            title: "Manage Your MeetCal Subscription in the App",
            description: "Open MeetCal on iOS or Android to start, change, restore, or cancel your subscription.",
            indexable: false,
            canonical: true,
        },
        "/link" => PageMetadata {
            name: "Approve a CLI Sign-In",
            title: "Approve a MeetCal CLI Sign-In",
            description: "Sign in to approve or deny a MeetCal CLI sign-in request from meetcal login.",
            indexable: false,
            canonical: true,
        },
        SCHEDULE_BUILDER_PATH => PageMetadata {
            name: "Schedule Builder",
            title: "Weightlifting Meet Schedule Builder by MeetCal",
            description: "Free for meet organizers: paste a meet's Sport80 link, build the meet's sessions in one click, adjust them, and export or publish the schedule.",
            indexable: true,
            canonical: true,
        },
        "/submit-meet" => PageMetadata {
            name: "Submit a Meet",
            title: "Submit a Meet to MeetCal",
            description: "Send MeetCal the schedule and start lists of a weightlifting meet it doesn't cover yet, and we'll add the meet.",
            indexable: false,
            canonical: true,
        },
        _ => PageMetadata {
            name: "Page Not Found",
            title: "Page Not Found - MeetCal",
            description: "The requested MeetCal page could not be found.",
            indexable: false,
            canonical: false,
        },
    }
}

fn data_page_metadata(page: &DataPageLink) -> PageMetadata {
    PageMetadata {
        name: page.label,
        title: page.seo_title,
        description: page.seo_description,
        indexable: page.access == Access::Free,
        canonical: true,
    }
}

#[component]
pub fn RouteMetadata() -> impl IntoView {
    let location = use_location();

    Effect::new(move |served: Option<String>| {
        let path = location.pathname.get();
        let served = served.unwrap_or_else(|| path.clone());
        let metadata = metadata_for_path(&path);
        let Some(document) = web_sys::window().and_then(|window| window.document()) else {
            return served;
        };

        document.set_title(metadata.title);
        set_content(&document, "meta-description", metadata.description);
        set_content(
            &document,
            "meta-robots",
            if metadata.indexable {
                "index, follow"
            } else {
                "noindex, nofollow"
            },
        );
        set_content(&document, "meta-og-title", metadata.title);
        set_content(&document, "meta-og-description", metadata.description);
        set_content(&document, "meta-twitter-title", metadata.title);
        set_content(&document, "meta-twitter-description", metadata.description);

        let canonical = format!("{SITE_URL}{path}");
        set_canonical_link(&document, metadata.canonical.then_some(canonical.as_str()));
        if path != served {
            remove_structured_data(&document);
        }
        set_content(&document, "meta-og-url", &canonical);
        served
    });

    view! { <></> }
}

const CANONICAL_ID: &str = "canonical-url";
const STRUCTURED_DATA_ID: &str = "structured-data";

fn set_canonical_link(document: &web_sys::Document, href: Option<&str>) {
    let existing = document.get_element_by_id(CANONICAL_ID);
    let Some(href) = href else {
        if let Some(link) = existing {
            link.remove();
        }
        return;
    };
    let link = match existing {
        Some(link) => link,
        None => {
            let Ok(link) = document.create_element("link") else {
                return;
            };
            let Ok(Some(head)) = document.query_selector("head") else {
                return;
            };
            link.set_id(CANONICAL_ID);
            let _ = link.set_attribute("rel", "canonical");
            if head.append_child(&link).is_err() {
                return;
            }
            link
        }
    };
    let _ = link.set_attribute("href", href);
}

fn set_content(document: &web_sys::Document, id: &str, value: &str) {
    set_attribute(document, id, "content", value);
}

fn set_attribute(document: &web_sys::Document, id: &str, attribute: &str, value: &str) {
    if let Some(element) = document.get_element_by_id(id) {
        let _ = element.set_attribute(attribute, value);
    }
}

fn remove_structured_data(document: &web_sys::Document) {
    if let Some(data) = document.get_element_by_id(STRUCTURED_DATA_ID) {
        data.remove();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    const SOCIAL_IMAGE: &str = "https://www.meetcal.app/images/social-card.png";
    const TITLE_LENGTHS: std::ops::RangeInclusive<usize> = 30..=60;

    fn indexable_paths() -> Vec<&'static str> {
        shell_paths()
            .filter(|path| metadata_for_path(path).indexable)
            .collect()
    }

    #[test]
    fn the_pages_search_engines_may_list() {
        assert_eq!(
            indexable_paths(),
            [
                "/",
                "/features",
                "/pricing",
                "/weightlifting-rankings",
                "/weightlifting-records",
                "/weightlifting-meets",
                "/privacy",
                "/terms",
                "/schedule-builder",
                "/wrapped",
            ]
        );
        assert!(!metadata_for_path("/missing").indexable);
    }

    #[test]
    fn an_indexable_title_is_neither_cut_short_nor_too_short() {
        for path in indexable_paths() {
            let title = metadata_for_path(path).title;
            assert!(
                TITLE_LENGTHS.contains(&title.chars().count()),
                "{path}: {title}"
            );
            assert!(title.contains("MeetCal"), "{path}: {title}");
        }
    }

    #[test]
    fn no_two_pages_share_a_name_title_or_description() {
        let all = shell_paths().map(metadata_for_path).collect::<Vec<_>>();
        for (what, field) in [
            (
                "name",
                (|page| page.name) as fn(&PageMetadata) -> &'static str,
            ),
            ("title", |page| page.title),
            ("description", |page| page.description),
        ] {
            let distinct = all.iter().map(field).collect::<BTreeSet<_>>();
            assert_eq!(distinct.len(), all.len(), "two pages share a {what}");
        }
    }

    #[test]
    fn metadata_says_athletes_and_uses_no_em_dash() {
        for page in shell_paths().chain(["/missing"]).map(metadata_for_path) {
            for text in [page.name, page.title, page.description] {
                assert!(!text.contains('\u{2014}'), "{text}");
                assert!(!text.to_lowercase().contains("lifters"), "{text}");
            }
        }
    }

    #[test]
    fn free_data_pages_describe_themselves_as_free() {
        let wrapped = metadata_for_path("/wrapped");
        assert!(wrapped.description.starts_with("Free"));
        assert!(!wrapped.description.contains("subscription"));
    }

    #[test]
    fn only_unknown_pages_lack_a_canonical_url() {
        for path in shell_paths() {
            assert!(metadata_for_path(path).canonical, "{path}");
        }
        assert!(!metadata_for_path("/missing").canonical);
    }

    #[test]
    fn the_sitemap_dates_every_indexable_page_and_lists_no_other() {
        let sitemap = include_str!("../../public/sitemap.xml");
        let listed = sitemap
            .lines()
            .filter_map(|line| line.split_once("<loc>")?.1.split_once("</loc>"))
            .map(|(url, rest)| {
                let date = rest
                    .strip_prefix("<lastmod>")
                    .and_then(|rest| rest.split_once("</lastmod>"))
                    .map(|(date, _)| date)
                    .unwrap_or_default();
                assert!(
                    date.len() == 10 && date.starts_with("20"),
                    "{url} has no lastmod"
                );
                url.to_owned()
            })
            .collect::<BTreeSet<_>>();
        let expected = indexable_paths()
            .into_iter()
            .map(|path| format!("{SITE_URL}{path}"))
            .collect::<BTreeSet<_>>();
        assert_eq!(listed, expected);
    }

    #[test]
    fn static_urls_name_the_canonical_host() {
        let html = include_str!("../../index.html");
        assert_eq!(html.matches(SOCIAL_IMAGE).count(), 2);
        for (name, text) in [
            ("index.html", html),
            (
                "generate-bootstrap.sh",
                include_str!("../../scripts/generate-bootstrap.sh"),
            ),
            ("sitemap.xml", include_str!("../../public/sitemap.xml")),
            ("robots.txt", include_str!("../../public/robots.txt")),
        ] {
            assert!(
                !text.contains("https://meetcal.app"),
                "{name} names the apex host, which redirects to {SITE_URL}"
            );
            assert!(text.contains(SITE_URL), "{name} should name {SITE_URL}");
        }
    }
}
