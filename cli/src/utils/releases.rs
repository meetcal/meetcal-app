use std::cmp::Ordering;
use std::fmt;

use anyhow::{Context, Result, bail};
use serde::Deserialize;

pub(crate) const RELEASES_URL: &str =
    "https://api.github.com/repos/meetcal/meetcal-app/releases?per_page=100";

pub(crate) const RELEASES_URL_ENV: &str = "MEETCAL_RELEASES_URL";

pub(crate) const TAG_PREFIX: &str = "cli-v";

pub(crate) const CHECKSUMS_ASSET: &str = "SHA256SUMS";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Version {
    pub(crate) major: u64,
    pub(crate) minor: u64,
    pub(crate) patch: u64,
}

impl Version {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let mut parts = text.trim().split('.');
        let mut part = || parts.next()?.parse::<u64>().ok();
        let version = Version {
            major: part()?,
            minor: part()?,
            patch: part()?,
        };
        parts.next().is_none().then_some(version)
    }

    pub(crate) const fn current() -> Self {
        Version {
            major: decimal(env!("CARGO_PKG_VERSION_MAJOR")),
            minor: decimal(env!("CARGO_PKG_VERSION_MINOR")),
            patch: decimal(env!("CARGO_PKG_VERSION_PATCH")),
        }
    }

    pub(crate) fn tag(&self) -> String {
        format!("{TAG_PREFIX}{self}")
    }
}

const fn decimal(digits: &str) -> u64 {
    let mut remaining = digits.as_bytes();
    let mut value = 0;
    while let [digit, rest @ ..] = remaining {
        value = value * 10 + digit.wrapping_sub(b'0') as u64;
        remaining = rest;
    }
    value
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct GithubRelease {
    pub(crate) tag_name: String,
    #[serde(default)]
    pub(crate) draft: bool,
    #[serde(default)]
    pub(crate) prerelease: bool,
    #[serde(default)]
    pub(crate) assets: Vec<Asset>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct Asset {
    pub(crate) name: String,
    pub(crate) browser_download_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Release {
    pub(crate) version: Version,
    pub(crate) assets: Vec<Asset>,
}

impl Release {
    pub(crate) fn asset_url(&self, name: &str) -> Option<&str> {
        self.assets
            .iter()
            .find(|asset| asset.name == name)
            .map(|asset| asset.browser_download_url.as_str())
    }
}

pub(crate) fn newest(releases: Vec<GithubRelease>) -> Option<Release> {
    releases
        .into_iter()
        .filter(|release| !release.draft && !release.prerelease)
        .filter_map(|release| {
            let version = Version::parse(release.tag_name.strip_prefix(TAG_PREFIX)?)?;
            Some(Release {
                version,
                assets: release.assets,
            })
        })
        .max_by(|a, b| a.version.cmp(&b.version))
}

pub(crate) fn is_newer(newest: Version, current: Version) -> bool {
    newest.cmp(&current) == Ordering::Greater
}

pub(crate) fn releases_url() -> String {
    std::env::var(RELEASES_URL_ENV)
        .ok()
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| RELEASES_URL.to_string())
}

pub(crate) async fn fetch_newest(client: &reqwest::Client) -> Result<Option<Release>> {
    let url = releases_url();
    let response = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("Failed to reach GitHub for the CLI's releases")?;
    let status = response.status();
    if !status.is_success() {
        bail!("GitHub answered {status} for the CLI's releases");
    }
    let releases: Vec<GithubRelease> = response
        .json()
        .await
        .context("GitHub's release list was not the expected JSON")?;
    Ok(newest(releases))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, draft: bool, prerelease: bool) -> GithubRelease {
        GithubRelease {
            tag_name: tag.to_string(),
            draft,
            prerelease,
            assets: vec![],
        }
    }

    #[test]
    fn versions_parse_only_three_numbers() {
        assert_eq!(
            Version::parse("3.0.12"),
            Some(Version {
                major: 3,
                minor: 0,
                patch: 12
            })
        );
        for text in ["3.0", "3.0.0.1", "3.0.0-beta.1", "v3.0.0", "", "3..0"] {
            assert_eq!(Version::parse(text), None, "{text}");
        }
    }

    #[test]
    fn versions_compare_numerically() {
        let parse = |text| Version::parse(text).unwrap();
        assert!(is_newer(parse("3.0.10"), parse("3.0.9")));
        assert!(is_newer(parse("10.0.0"), parse("9.9.9")));
        assert!(!is_newer(parse("3.0.0"), parse("3.0.0")));
        assert!(!is_newer(parse("2.4.0"), parse("3.0.0")));
    }

    #[test]
    fn the_current_version_parses() {
        assert_eq!(Version::current().to_string(), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn newest_takes_the_highest_published_cli_tag() {
        let releases = vec![
            release("v6.2.0", false, false),
            release("cli-v3.1.0-rc.1", false, false),
            release("cli-v4.0.0", true, false),
            release("cli-v3.2.0", false, true),
            release("cli-v2.10.0", false, false),
            release("cli-v3.0.1", false, false),
            release("cli-v2.4.0", false, false),
        ];
        assert_eq!(newest(releases).unwrap().version.to_string(), "3.0.1");
    }

    #[test]
    fn no_cli_release_is_none() {
        assert_eq!(newest(vec![release("v6.2.0", false, false)]), None);
        assert_eq!(newest(vec![]), None);
    }

    #[test]
    fn tags_carry_the_prefix() {
        assert_eq!(Version::parse("3.0.0").unwrap().tag(), "cli-v3.0.0");
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
    use proptest::prelude::*;

    fn version() -> impl Strategy<Value = Version> {
        (any::<u64>(), any::<u64>(), any::<u64>()).prop_map(|(major, minor, patch)| Version {
            major,
            minor,
            patch,
        })
    }

    fn release(version: Version, draft: bool, prerelease: bool) -> GithubRelease {
        GithubRelease {
            tag_name: version.tag(),
            draft,
            prerelease,
            assets: Vec::new(),
        }
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn a_version_reads_back_from_how_it_is_written(version in version()) {
            prop_assert_eq!(Version::parse(&version.to_string()), Some(version));
            prop_assert_eq!(
                version.tag().strip_prefix(TAG_PREFIX).and_then(Version::parse),
                Some(version)
            );
        }

        #[test]
        fn any_text_reads_as_a_version_only_when_it_writes_back_alike(text in "[0-9. a-z+-]{0,16}") {
            if let Some(version) = Version::parse(&text) {
                prop_assert_eq!(Version::parse(&version.to_string()), Some(version));
            }
        }

        #[test]
        fn the_newest_release_is_the_highest_published_version_in_any_order(
            (listed, shuffled) in prop::collection::vec((version(), any::<bool>(), any::<bool>()), 0..10)
                .prop_flat_map(|listed| (Just(listed.clone()), Just(listed).prop_shuffle())),
        ) {
            let releases = |listed: Vec<(Version, bool, bool)>| {
                listed
                    .into_iter()
                    .map(|(version, draft, prerelease)| release(version, draft, prerelease))
                    .collect::<Vec<_>>()
            };
            let published = listed
                .iter()
                .filter(|(_, draft, prerelease)| !draft && !prerelease)
                .map(|(version, _, _)| *version)
                .max();
            let newest_version = |listed| newest(releases(listed)).map(|release| release.version);
            prop_assert_eq!(newest_version(listed), published);
            prop_assert_eq!(newest_version(shuffled), published);
        }
    }
}
