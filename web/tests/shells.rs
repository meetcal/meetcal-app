#![recursion_limit = "256"]

use leptos::prelude::*;
use leptos_router::location::RequestUrl;
use meetcal_web::app::WasmAppRoutes;
use meetcal_web::auth::{AuthContext, initial_auth_state};
use meetcal_web::components::seo::{MARKETING_PAGES, PageMetadata, metadata_for_path, shell_paths};
use meetcal_web::components::structured_data::structured_data;
use meetcal_web::components::subscription_gate::provide_access;
use meetcal_web::routes::{WasmApp, route_needs_sign_in};
use meetcal_web::utils::organization::{
    CONTACT_EMAIL, GITHUB_URL, INSTAGRAM_URL, LEGAL_NAME, contact_link,
};
use meetcal_web::utils::page::copyright_year;
use std::path::{Path, PathBuf};

struct NothingRuns;

impl any_spawner::CustomExecutor for NothingRuns {
    fn spawn(&self, _: any_spawner::PinnedFuture<()>) {}
    fn spawn_local(&self, _: any_spawner::PinnedLocalFuture<()>) {}
    fn poll_local(&self) {}
}

const NOT_FOUND_PATH: &str = "/page-not-found";
const BUILD_YEAR: &str = "{{build-year}}";

fn first_frame(path: &str) -> String {
    let _ = any_spawner::Executor::init_custom_executor(NothingRuns);
    let owner = Owner::new();
    owner.set();
    provide_context(RequestUrl::new(path));
    provide_context(AuthContext::prerendered(initial_auth_state(
        route_needs_sign_in(path),
    )));
    provide_access();
    let html = view! { <WasmAppRoutes app=WasmApp::serving(path) /> }.to_html();
    drop(owner);
    let html = html.replace("<!>", "").replace("<form ", "<form inert ");
    without_lazy_downloads(&with_the_build_year(&html))
}

fn with_the_build_year(html: &str) -> String {
    html.replace(
        &format!("© {} ", copyright_year()),
        &format!("© {BUILD_YEAR} "),
    )
}

fn without_lazy_downloads(html: &str) -> String {
    let mut pieces = html.split("<img ");
    let mut out = pieces.next().unwrap_or_default().to_owned();
    for piece in pieces {
        match piece.split_once('>') {
            Some((attributes, after)) => {
                let tag = format!("<img {attributes}>");
                if tag.contains(r#"loading="lazy""#) {
                    out.push_str(&tag.replace(" src=\"", " data-app-src=\""));
                } else {
                    out.push_str(&tag);
                }
                out.push_str(after);
            }
            None => {
                out.push_str("<img ");
                out.push_str(piece);
            }
        }
    }
    out
}

fn stem(path: &str) -> &str {
    match path {
        "/" => "index",
        NOT_FOUND_PATH => "404",
        path => path.trim_start_matches('/'),
    }
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn route_line(path: &str, metadata: PageMetadata) -> String {
    let robots = if metadata.indexable {
        "index, follow"
    } else {
        "noindex, nofollow"
    };
    let canonical = if metadata.canonical { path } else { "" };
    let app_loads = if MARKETING_PAGES.contains(&path) {
        "after-paint"
    } else {
        "with-page"
    };
    format!(
        "{}|{}|{}|{}|{}|{app_loads}\n",
        stem(path),
        canonical,
        escaped(metadata.title),
        escaped(metadata.description),
        robots
    )
}

fn expected_shells() -> Vec<(String, String)> {
    let mut files = Vec::new();
    let mut routes = String::new();
    for path in shell_paths().chain([NOT_FOUND_PATH]) {
        routes.push_str(&route_line(path, metadata_for_path(path)));
        files.push((format!("{}.html", stem(path)), first_frame(path) + "\n"));
        if let Some(data) = structured_data(path) {
            files.push((format!("{}.jsonld", stem(path)), data + "\n"));
        }
    }
    files.push(("routes.txt".to_owned(), routes));
    files
}

fn main_content(shell: &str) -> &str {
    shell
        .split_once("<main ")
        .and_then(|(_, rest)| rest.split_once('>'))
        .and_then(|(_, rest)| rest.rsplit_once("</main>"))
        .map_or("", |(content, _)| content)
}

fn dated(sitemap: &str, path: &str, date: &str) -> String {
    let entry = format!("<loc>https://www.meetcal.app{path}</loc>");
    let Some((before, after)) = sitemap.split_once(&entry) else {
        return sitemap.replace(
            "</urlset>",
            &format!("  <url>{entry}<lastmod>{date}</lastmod></url>\n</urlset>"),
        );
    };
    let rest = after
        .strip_prefix("<lastmod>")
        .and_then(|after| after.split_once("</lastmod>"))
        .map_or(after, |(_, rest)| rest);
    format!("{before}{entry}<lastmod>{date}</lastmod>{rest}")
}

fn today() -> std::io::Result<String> {
    let date = std::process::Command::new("date")
        .args(["-u", "+%Y-%m-%d"])
        .output()?;
    Ok(String::from_utf8_lossy(&date.stdout).trim().to_owned())
}

fn date_the_pages_whose_content_changed(
    shells: &Path,
    expected: &[(String, String)],
) -> std::io::Result<()> {
    let file = shells.join("../public/sitemap.xml");
    let mut sitemap = std::fs::read_to_string(&file)?;
    for path in shell_paths().filter(|path| metadata_for_path(path).indexable) {
        let name = format!("{}.html", stem(path));
        let committed = std::fs::read_to_string(shells.join(&name)).unwrap_or_default();
        let is_changed = expected
            .iter()
            .any(|(file, shell)| *file == name && main_content(shell) != main_content(&committed));
        if is_changed {
            sitemap = dated(&sitemap, path, &today()?);
        }
    }
    std::fs::write(file, sitemap)
}

#[test]
fn the_committed_shells_are_the_first_frame_the_app_renders_on_each_route() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("shells");
    let update = std::env::var_os("UPDATE_SHELLS").is_some();
    if update {
        std::fs::create_dir_all(&dir).unwrap();
    }
    let expected = expected_shells();
    if update {
        date_the_pages_whose_content_changed(&dir, &expected).unwrap();
    }
    let mut stale = Vec::new();
    for (name, contents) in expected {
        let file = dir.join(&name);
        if update {
            std::fs::write(&file, &contents).unwrap();
        } else if std::fs::read_to_string(&file).ok().as_deref() != Some(contents.as_str()) {
            stale.push(name);
        }
    }
    assert!(
        stale.is_empty(),
        "shells/ is out of date for {stale:?}: run UPDATE_SHELLS=1 cargo test --test shells"
    );
}

#[test]
fn a_shell_leaves_the_images_the_app_loads_lazily_to_the_app() {
    let shell = without_lazy_downloads(
        r#"<img src="/a.png" alt="A"><img src="/b.webp" alt="" loading="lazy">"#,
    );
    assert_eq!(
        shell,
        r#"<img src="/a.png" alt="A"><img data-app-src="/b.webp" alt="" loading="lazy">"#
    );
}

#[test]
fn a_shell_leaves_the_copyright_year_to_the_build() {
    assert_eq!(
        with_the_build_year(&format!("<p>© {} MeetCal LLC</p>", copyright_year())),
        "<p>© {{build-year}} MeetCal LLC</p>"
    );
}

#[test]
fn both_apps_show_the_support_address_without_javascript() {
    for template in [
        include_str!("../index.html"),
        include_str!("../schedule-builder.html"),
    ] {
        let fallback = template
            .split_once("<noscript>")
            .unwrap()
            .1
            .split_once("</noscript>")
            .unwrap()
            .0;
        assert!(fallback.contains(CONTACT_EMAIL));
    }
}

#[test]
fn every_route_shell_has_the_whole_page_frame() {
    for (name, contents) in expected_shells() {
        if !name.ends_with(".html") {
            continue;
        }
        let first_link = contents.split_once("<a ").unwrap().1;
        let first_link = first_link.split_once('>').unwrap().0;
        assert!(first_link.contains("href=\"#main-content\""), "{name}");
        for (part, count) in [
            ("<header class=\"site-header\"", 1),
            ("<main id=\"main-content\" tabindex=\"-1\">", 1),
            ("<footer class=\"site-footer\"", 1),
            ("<h1", 1),
        ] {
            assert_eq!(contents.matches(part).count(), count, "{name}: {part}");
        }
        let header = contents.split_once("</header>").unwrap().0;
        for link in [INSTAGRAM_URL, GITHUB_URL, &contact_link()] {
            assert!(header.contains(link), "{name}: the header lacks {link}");
        }
        let footer = contents.split_once("<footer ").unwrap().1;
        for link in [
            "https://apps.apple.com/us/app/meetcal/id6741133286",
            "https://play.google.com/store/apps/details?id=com.memohnsen.meetcal",
            "/pricing",
            "/privacy",
            "/terms",
        ] {
            assert!(footer.contains(link), "{name}: the footer lacks {link}");
        }
        let notice = format!("© {BUILD_YEAR} {LEGAL_NAME}. All rights reserved.");
        assert!(
            footer.contains(&notice),
            "{name}: the footer lacks {notice}"
        );
    }
}

fn words(html: &str) -> usize {
    let mut text = String::new();
    let mut in_tag = false;
    for character in html.chars() {
        match character {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                text.push(' ');
            }
            _ if !in_tag => text.push(character),
            _ => {}
        }
    }
    text.split_whitespace().count()
}

#[test]
fn an_indexable_page_says_enough_to_be_worth_listing() {
    for path in shell_paths().filter(|path| metadata_for_path(path).indexable) {
        let count = words(main_content(&first_frame(path)));
        assert!(count >= 150, "{path} has {count} words");
    }
}

#[test]
fn updating_a_page_dates_it_in_the_sitemap() {
    let sitemap = "<urlset>\n  <url><loc>https://www.meetcal.app/</loc><lastmod>2026-01-02</lastmod></url>\n</urlset>\n";
    assert_eq!(
        dated(sitemap, "/", "2026-02-03"),
        "<urlset>\n  <url><loc>https://www.meetcal.app/</loc><lastmod>2026-02-03</lastmod></url>\n</urlset>\n"
    );
    assert_eq!(
        dated(sitemap, "/new", "2026-02-03"),
        "<urlset>\n  <url><loc>https://www.meetcal.app/</loc><lastmod>2026-01-02</lastmod></url>\n  <url><loc>https://www.meetcal.app/new</loc><lastmod>2026-02-03</lastmod></url>\n</urlset>\n"
    );
}
