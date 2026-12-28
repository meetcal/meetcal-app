use crate::components::guide::{GuideList, GuideSection, GuideSections, table_markup};
use crate::components::store_links::StoreLinks;
use crate::routes::catalog::{
    ADAPTIVE_RECORDS, DataPageLink, MEET_CENTER, NATIONAL_RANKINGS, RANKINGS, RECORDS, RESULTS,
    WSO_RECORDS,
};
use crate::routes::{MEETS_GUIDE_PATH, PRICING_PATH, RANKINGS_GUIDE_PATH, RECORDS_GUIDE_PATH};
use leptos::prelude::*;
use leptos_router::components::A;
use leptos_router::hooks::use_location;

const SAMPLE_NOTICE: &str = "Illustrative sample. These are not real athletes, records, or meets.";

struct SampleTable {
    title: &'static str,
    headers: &'static [&'static str],
    rows: &'static [&'static [&'static str]],
}

struct Guide {
    path: &'static str,
    title: &'static str,
    intro: &'static str,
    sections: &'static [GuideSection],
    samples: &'static [SampleTable],
    data_pages: &'static [DataPageLink],
}

const GUIDES: &[Guide] = &[
    Guide {
        path: RANKINGS_GUIDE_PATH,
        title: "Weightlifting Rankings Explained",
        intro: "Rankings show where an athlete stands against others in the same division. MeetCal has two kinds: international rankings and national rankings.",
        sections: &RANKINGS_TEXT,
        samples: &[
            SampleTable {
                title: "Sample International Ranking",
                headers: &[
                    "Rank",
                    "Athlete",
                    "Weight Class",
                    "Total",
                    "A Standard",
                    "Percent A",
                ],
                rows: &[
                    &["1", "Sample Athlete A", "63kg", "210", "200", "105"],
                    &["2", "Sample Athlete B", "77kg", "224", "220", "101.8"],
                    &["3", "Sample Athlete C", "53kg", "171", "180", "95"],
                ],
            },
            SampleTable {
                title: "Sample National Ranking",
                headers: &["Rank", "Athlete", "Total", "Date"],
                rows: &[
                    &["1", "Sample Athlete D", "205", "Mar 14, 2026"],
                    &["2", "Sample Athlete E", "198", "Jun 6, 2026"],
                    &["3", "Sample Athlete F", "191", "Jan 24, 2026"],
                ],
            },
        ],
        data_pages: &[RANKINGS, NATIONAL_RANKINGS],
    },
    Guide {
        path: RECORDS_GUIDE_PATH,
        title: "Weightlifting Records Explained",
        intro: "A record is the heaviest lift an organization recognizes in one division. MeetCal brings national, international, state, and adaptive records into one place.",
        sections: &RECORDS_TEXT,
        samples: &[SampleTable {
            title: "Sample Record Table",
            headers: &[
                "Gender",
                "Age",
                "Weight Class",
                "Snatch",
                "Clean & Jerk",
                "Total",
            ],
            rows: &[
                &["Women", "Senior", "63kg", "100", "125", "222"],
                &["Women", "Senior", "69kg", "105", "131", "234"],
                &["Men", "Senior", "88kg", "160", "200", "355"],
            ],
        }],
        data_pages: &[RECORDS, WSO_RECORDS, ADAPTIVE_RECORDS],
    },
    Guide {
        path: MEETS_GUIDE_PATH,
        title: "Weightlifting Meets Explained",
        intro: "A weightlifting meet can run for days on several platforms. Here is how to read its schedule, start list, and results.",
        sections: &MEETS_TEXT,
        samples: &[
            SampleTable {
                title: "Sample Meet Schedule",
                headers: &[
                    "Date",
                    "Session",
                    "Platform",
                    "Weight Class",
                    "Weigh-In",
                    "Start",
                ],
                rows: &[
                    &[
                        "Jun 6, 2026",
                        "1",
                        "Red",
                        "Women 53kg",
                        "6:00 AM",
                        "8:00 AM",
                    ],
                    &[
                        "Jun 6, 2026",
                        "1",
                        "Blue",
                        "Women 58kg",
                        "6:00 AM",
                        "8:00 AM",
                    ],
                    &["Jun 6, 2026", "2", "Red", "Men 79kg", "8:00 AM", "10:00 AM"],
                ],
            },
            SampleTable {
                title: "Sample Results",
                headers: &[
                    "Athlete", "Snatch 1", "Snatch 2", "Snatch 3", "C&J 1", "C&J 2", "C&J 3",
                    "Total",
                ],
                rows: &[
                    &[
                        "Sample Athlete G",
                        "80",
                        "84",
                        "-87",
                        "100",
                        "105",
                        "-109",
                        "189",
                    ],
                    &[
                        "Sample Athlete H",
                        "78",
                        "-82",
                        "82",
                        "-101",
                        "101",
                        "104",
                        "186",
                    ],
                ],
            },
        ],
        data_pages: &[MEET_CENTER, RESULTS],
    },
];

#[component]
pub fn GuidePage() -> impl IntoView {
    let path = use_location().pathname.get_untracked();
    let guide = GUIDES.iter().find(|guide| guide.path == path)?;
    Some(view! {
        <article class="data-page guide-page">
            <p class="data-eyebrow">"Competition Data Guide"</p>
            <h1>{guide.title}</h1>
            <p class="data-intro">{guide.intro}</p>
            <GuideSections sections=guide.sections />
            {guide.samples
                .iter()
                .map(|sample| view! {
                    <section class="guide-section">
                        <h2>{sample.title}</h2>
                        <p>{SAMPLE_NOTICE}</p>
                        <div inner_html=table_markup(sample.title, sample.headers, sample.rows)></div>
                    </section>
                })
                .collect_view()}
            <section class="guide-section">
                <h2>"See the Real Data"</h2>
                <p>"The pages below need a MeetCal account and a subscription. " <A href=PRICING_PATH>"See Plans and Prices"</A></p>
                <ul>
                    {guide.data_pages
                        .iter()
                        .map(|page| view! { <li><A href=page.path>{page.label}</A> ": " {page.description}</li> })
                        .collect_view()}
                </ul>
                <StoreLinks />
            </section>
        </article>
    })
}

const RANKINGS_TEXT: [GuideSection; 3] = [
    GuideSection {
        title: "International Rankings",
        text: "An international ranking orders athletes by how close their total is to the A standard for their weight class. That score is called percent of A, so athletes from different weight classes can be compared on one list. A score of 100 means the athlete’s total equals the A standard. Rankings are kept for each meet, gender, and age category.",
        list: GuideList::None,
    },
    GuideSection {
        title: "National Rankings",
        text: "A national ranking covers one division, such as one weight class in one age group. Each athlete appears once, with their best total. You can rank all results on file or a single competition year.",
        list: GuideList::None,
    },
    GuideSection {
        title: "How to Read a Ranking",
        text: "Check these points before you compare two athletes.",
        list: GuideList::Points(&[
            "Division: gender, age category, and weight class all change who is on the list.",
            "Total: the best snatch plus the best clean and jerk from the same meet.",
            "Date: a recent total says more about current form than an old one.",
            "Ties: athletes with the same total can share a rank.",
        ]),
    },
];

const RECORDS_TEXT: [GuideSection; 3] = [
    GuideSection {
        title: "The Three Lifts on Record",
        text: "Each division has a record for the snatch, the clean and jerk, and the total. Three athletes can hold the three records in one weight class, so the total record can be lower than the two lift records added together.",
        list: GuideList::None,
    },
    GuideSection {
        title: "Who Keeps Records",
        text: "The same weight class can have several records, one for each organization that keeps them.",
        list: GuideList::Points(&[
            "USA Weightlifting (USAW) keeps American records.",
            "USA Masters Weightlifting (USAMW) keeps records for masters age groups.",
            "The International Weightlifting Federation (IWF) keeps world records.",
            "Weightlifting state organizations (WSOs) keep records for their own states or regions.",
        ]),
    },
    GuideSection {
        title: "How to Read a Record Table",
        text: "Find the organization first, then the gender, age category, and weight class. All lifts are in kilograms. When a federation changes its weight classes, the new classes start their own records.",
        list: GuideList::None,
    },
];

const MEETS_TEXT: [GuideSection; 3] = [
    GuideSection {
        title: "Sessions, Platforms, and Weigh-Ins",
        text: "A meet is split into sessions. Each session groups athletes by gender, weight class, and often by entry total, and runs on one or more platforms. Weigh-ins open two hours before the session starts, so the weigh-in time matters as much as the start time.",
        list: GuideList::None,
    },
    GuideSection {
        title: "Start Lists",
        text: "The start list names every athlete in the meet with their club, weight class, entry total, and session. The entry total is what the athlete expects to lift. It helps decide which session they are placed in.",
        list: GuideList::None,
    },
    GuideSection {
        title: "How Results Are Read",
        text: "Every athlete gets three attempts at the snatch, then three at the clean and jerk.",
        list: GuideList::Points(&[
            "The best good lift in each counts, and the two add up to the total.",
            "A missed attempt is often shown as a negative number.",
            "An athlete with no good lift in one of the two has no total.",
            "Make rate is the share of attempts that were good lifts.",
        ]),
    },
];
