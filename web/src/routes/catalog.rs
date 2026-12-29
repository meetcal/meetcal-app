pub(crate) const QUALIFYING_TOTALS_COLUMNS: usize = 5;
pub(crate) const STANDARDS_COLUMNS: usize = 5;
pub(crate) const RANKINGS_COLUMNS: usize = 8;
pub(crate) const RECORDS_COLUMNS: usize = 7;
pub(crate) const ADAPTIVE_RECORDS_COLUMNS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DataPageLink {
    pub path: &'static str,
    pub label: &'static str,
    pub heading: &'static str,
    pub intro: &'static str,
    pub description: &'static str,
    pub seo_title: &'static str,
    pub seo_description: &'static str,
    pub access: Access,
    pub first_view: FirstView,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FirstView {
    Table {
        columns: usize,
    },
    Search {
        field: SearchField,
        prompt: &'static str,
    },
    Form,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchField {
    pub input_id: &'static str,
    pub label: &'static str,
    pub input_class: &'static str,
    pub wrapper_class: &'static str,
    pub loading: &'static str,
}

pub const MEET_SEARCH: SearchField = SearchField {
    input_id: "meet-search-input",
    label: "Meet",
    input_class: "data-filter data-filter-wide",
    wrapper_class: "meet-search",
    loading: "Loading meets…",
};

pub const MEET_SEARCH_PROMPT: &str = "Search for and select a meet to load its competition data.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Subscription,
    Free,
}

pub const QUALIFYING_TOTALS: DataPageLink = DataPageLink {
    path: "/qualifying-totals",
    label: "Qualifying Totals",
    heading: "Qualifying Totals",
    intro: "Filter qualification totals by event, gender, age category, or weight class.",
    description: "Qualification totals by event, division, and weight class.",
    seo_title: "Weightlifting Qualifying Totals by MeetCal",
    seo_description: "Look up weightlifting qualifying totals by event, gender, age category, and weight class. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Table {
        columns: QUALIFYING_TOTALS_COLUMNS,
    },
};

pub const STANDARDS: DataPageLink = DataPageLink {
    path: "/standards",
    label: "Standards",
    heading: "Standards",
    intro: "A and B standards by gender, age category, and weight class.",
    description: "A and B standards by division and weight class.",
    seo_title: "Weightlifting Standards by MeetCal",
    seo_description: "Compare weightlifting A and B standards by gender, age category, and weight class. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Table {
        columns: STANDARDS_COLUMNS,
    },
};

pub const RESULTS: DataPageLink = DataPageLink {
    path: "/results",
    label: "Results",
    heading: "Results",
    intro: "Search an athlete’s competition history.",
    description: "Search an athlete’s competition results from the last 20 years.",
    seo_title: "Athlete Competition Results by MeetCal",
    seo_description: "Search an athlete's weightlifting competition history, with every attempt, best lift, and total. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const MEET_CENTER: DataPageLink = DataPageLink {
    path: "/meet-center",
    label: "Meets",
    heading: "Meets",
    intro: "Search all meets to see venue details, session schedules, start lists, and published results.",
    description: "Venue details, schedules, start lists, and complete meet results.",
    seo_title: "Weightlifting Meets, Schedules & Results by MeetCal",
    seo_description: "Search weightlifting meets for venue details, session schedules, start lists, and published results. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Search {
        field: MEET_SEARCH,
        prompt: MEET_SEARCH_PROMPT,
    },
};

pub const CLUB_DASHBOARD: DataPageLink = DataPageLink {
    path: "/club-dashboard",
    label: "Club Dashboard",
    heading: "Club Meet Dashboard",
    intro: "Review a club’s athletes, medals, PRs, make rates, and meet totals.",
    description: "Meet performance, medals, PRs, make rates, and athlete totals by club.",
    seo_title: "Weightlifting Club Meet Dashboard by MeetCal",
    seo_description: "See how a weightlifting club performed at a meet: medals, PRs, make rates, and athlete totals. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const WSO_DASHBOARD: DataPageLink = DataPageLink {
    path: "/wso-dashboard",
    label: "WSO Dashboard",
    heading: "WSO Meet Dashboard",
    intro: "See participation, make rates, lifted volume, and athlete totals for one WSO at a meet.",
    description: "Participation, make rates, lifted volume, and results for a selected WSO.",
    seo_title: "USAW WSO Meet Dashboard by MeetCal",
    seo_description: "See one USA Weightlifting WSO at a meet: participation, make rates, lifted volume, and totals. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const WSO_ELITE: DataPageLink = DataPageLink {
    path: "/wso-elite",
    label: "WSO Elite",
    heading: "WSO Elite",
    intro: "Find a WSO’s top 20 women and men overall and in each age group, scored by % of A standard, Q-points, Q-masters, or Sinclair.",
    description: "A WSO's top athletes overall and by age group, by % of A, Q-points, or Sinclair.",
    seo_title: "USAW WSO Elite Athletes by MeetCal",
    seo_description: "Find a WSO's top 20 women and men, overall and by age group, by % of A standard, Q-points, or Sinclair. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const WRAPPED: DataPageLink = DataPageLink {
    path: "/wrapped",
    label: "Athlete Wrapped",
    heading: "Athlete Wrapped",
    intro: "Summarize an athlete’s competition year, best lifts, make rate, and progress.",
    description: "Free yearly athlete recaps with best lifts, make rate, and progress.",
    seo_title: "Weightlifting Athlete Wrapped by MeetCal",
    seo_description: "Free Weightlifting Wrapped: an athlete's competition year in numbers, with meets, best lifts, make rate, and progress.",
    access: Access::Free,
    first_view: FirstView::Form,
};

pub const RANKINGS: DataPageLink = DataPageLink {
    path: "/rankings",
    label: "Rankings",
    heading: "International Rankings",
    intro: "Browse current international rankings by meet, gender, age, or weight class.",
    description: "International rankings, totals, and percentage scores.",
    seo_title: "International Weightlifting Rankings by MeetCal",
    seo_description: "Browse international weightlifting rankings by meet, gender, age, and weight class, with percent of the A standard. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Table {
        columns: RANKINGS_COLUMNS,
    },
};

pub const NATIONAL_RANKINGS: DataPageLink = DataPageLink {
    path: "/national-rankings",
    label: "National Rankings",
    heading: "National Rankings",
    intro: "Find each athlete’s best total for a USAW or USAMW division. Add a year to limit the rankings to that season.",
    description: "USAW and USAMW rankings by division, with optional year filtering.",
    seo_title: "National Weightlifting Rankings by MeetCal",
    seo_description: "Rank athletes by best total in any USAW or USAMW division, for all time or a single year. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const RECORDS: DataPageLink = DataPageLink {
    path: "/records",
    label: "Records",
    heading: "Records",
    intro: "Filter record performances by organization, division, and weight class.",
    description: "Snatch, clean and jerk, and total records.",
    seo_title: "Weightlifting Records by MeetCal",
    seo_description: "Look up snatch, clean and jerk, and total records by organization, division, and weight class. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Table {
        columns: RECORDS_COLUMNS,
    },
};

pub const WSO_RECORDS: DataPageLink = DataPageLink {
    path: "/wso-records",
    label: "WSO Records",
    heading: "WSO Records",
    intro: "Browse records published by USA Weightlifting state organizations.",
    description: "State-organization records by division and weight class.",
    seo_title: "USAW WSO Records by MeetCal",
    seo_description: "Browse state-level weightlifting records from USA Weightlifting's WSOs by age group and weight class. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

pub const ADAPTIVE_RECORDS: DataPageLink = DataPageLink {
    path: "/adaptive-records",
    label: "Adaptive Records",
    heading: "Adaptive Records",
    intro: "Top USAW and USAMW adaptive performances by gender and weight class.",
    description: "Top adaptive performances by gender and weight class.",
    seo_title: "Adaptive Weightlifting Records by MeetCal",
    seo_description: "See the top USAW and USAMW adaptive weightlifting performances by gender and weight class. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Table {
        columns: ADAPTIVE_RECORDS_COLUMNS,
    },
};

pub const DATA_HOME: DataPageLink = DataPageLink {
    path: "/comp-data",
    label: "Competition Data",
    heading: "Find the Numbers You Need",
    intro: "Browse meets, team performance, athlete history, qualification data, rankings, and records.",
    description: "Every competition data page.",
    seo_title: "Competition Data by MeetCal",
    seo_description: "Open every MeetCal competition data page: meets, results, rankings, records, standards, and team dashboards. Included with a MeetCal subscription.",
    access: Access::Subscription,
    first_view: FirstView::Form,
};

impl DataPageLink {
    pub fn topic(&self) -> &'static str {
        if self.path == DATA_HOME.path {
            self.label
        } else {
            self.heading
        }
    }
}

pub const DATA_PAGES: [DataPageLink; 13] = [
    QUALIFYING_TOTALS,
    STANDARDS,
    RESULTS,
    MEET_CENTER,
    CLUB_DASHBOARD,
    WSO_DASHBOARD,
    WSO_ELITE,
    WRAPPED,
    RANKINGS,
    NATIONAL_RANKINGS,
    RECORDS,
    WSO_RECORDS,
    ADAPTIVE_RECORDS,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_paths_and_labels_are_unique_and_well_formed() {
        let mut paths = DATA_PAGES.map(|page| page.path).to_vec();
        let mut labels = DATA_PAGES.map(|page| page.label).to_vec();
        assert!(paths.iter().all(|path| path.starts_with('/')));
        paths.sort_unstable();
        paths.dedup();
        labels.sort_unstable();
        labels.dedup();
        assert_eq!(paths.len(), DATA_PAGES.len());
        assert_eq!(labels.len(), DATA_PAGES.len());
    }

    #[test]
    fn every_catalog_page_has_a_route_gated_by_its_access() {
        let routes = include_str!("../app.rs");
        for page in DATA_PAGES {
            let route = format!("path!(\"{}\")", page.path);
            let gated = format!("{route} view=|| view! {{ <SubscriptionGate page=catalog::");
            assert!(
                routes.contains(&route),
                "{} is missing from the router in app.rs",
                page.path
            );
            assert_eq!(
                routes.contains(&gated),
                page.access == Access::Subscription,
                "{} is gated in app.rs unlike its access, {:?}",
                page.path,
                page.access
            );
        }
    }

    #[test]
    fn every_catalog_page_has_a_page_shell_indexed_by_its_access() {
        let routes = include_str!("../../shells/routes.txt");
        for page in DATA_PAGES.iter().chain([&DATA_HOME]) {
            let stem = page.path.trim_start_matches('/');
            let escaped_title = page.seo_title.replace('&', "&amp;");
            let robots = match page.access {
                Access::Subscription => "noindex, nofollow",
                Access::Free => "index, follow",
            };
            let line = routes
                .lines()
                .find(|line| line.starts_with(&format!("{stem}|{}|", page.path)))
                .unwrap_or_else(|| panic!("shells/routes.txt has no line for {}", page.path));
            assert!(line.contains(&escaped_title), "{line}");
            assert!(line.ends_with(&format!("|{robots}|with-page")), "{line}");
        }
    }
}
