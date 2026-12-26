use anyhow::{Result, anyhow};
use serde::Serialize;
use serde_json::json;

use crate::utils::backend::{CONCURRENT_READS, FunctionError, in_order, queries, query};
use crate::utils::federations::HIDDEN_FEDERATIONS;
use crate::utils::format::us_date;
use crate::utils::names::{MAX_SUGGESTIONS, closest};
use meetcal_wire::answers::{AthleteAnswer, LifterCard, LifterChoice, LiftingResult, PrMarks};
use meetcal_wire::names::fold;

const UNKNOWN_LIFTER_STATUS: u16 = 404;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LifterFlag {
    Single,
    First,
    Second,
}

impl LifterFlag {
    pub(crate) const fn long(self) -> &'static str {
        match self {
            Self::Single => "lifter",
            Self::First => "first-lifter",
            Self::Second => "second-lifter",
        }
    }
}

#[derive(Clone, Debug, Default, clap::Args)]
pub struct LifterPick {
    #[arg(help = "One lifter's results, by the id a shared name lists")]
    #[arg(long = LifterFlag::Single.long(), value_name = "ID", conflicts_with = "other")]
    pub lifter: Option<String>,

    #[arg(help = "The name's results no one lifter holds")]
    #[arg(long)]
    pub other: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AthleteArgs<'a> {
    name: &'a str,
    include_federations: &'a [&'a str],
    #[serde(skip_serializing_if = "Option::is_none")]
    lifter: Option<&'a str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    other: bool,
}

#[derive(Debug)]
pub(crate) struct AthleteHistory {
    pub(crate) lifter: Option<LifterCard>,
    pub(crate) rows: Vec<LiftingResult>,
    pub(crate) prs: PrMarks,
}

pub(crate) async fn history(name: &str, pick: &LifterPick) -> Result<AthleteHistory> {
    history_for(name, pick, LifterFlag::Single).await
}

pub(crate) async fn history_for(
    name: &str,
    pick: &LifterPick,
    flag: LifterFlag,
) -> Result<AthleteHistory> {
    let args = AthleteArgs {
        name,
        include_federations: HIDDEN_FEDERATIONS,
        lifter: pick.lifter.as_deref(),
        other: pick.other,
    };
    let answer = match query(queries::ATHLETE, &args).await {
        Ok(answer) => answer,
        Err(error) if FunctionError::status_of(&error) == Some(UNKNOWN_LIFTER_STATUS) => {
            return Err(nobody_picked(name, pick).unwrap_or(error));
        }
        Err(error) => return Err(error),
    };
    match athlete_history(answer, flag)? {
        Some(history) => Ok(history),
        None => match nobody_picked(name, pick) {
            Some(error) => Err(error),
            None => Err(unknown_athlete(name).await),
        },
    }
}

fn nobody_picked(name: &str, pick: &LifterPick) -> Option<anyhow::Error> {
    if let Some(id) = &pick.lifter {
        return Some(anyhow!(
            "No results found for lifter {id} of athlete \"{name}\". Run again without the id to \
             see who has that name."
        ));
    }
    pick.other.then(|| {
        anyhow!(
            "No results found for athlete \"{name}\" that no one lifter holds. Run again without \
             --other to see the name's results."
        )
    })
}

fn athlete_history(answer: AthleteAnswer, flag: LifterFlag) -> Result<Option<AthleteHistory>> {
    match answer {
        AthleteAnswer::Choose {
            name,
            lifters,
            other_results,
        } => Err(anyhow!(shared_name(&name, &lifters, other_results, flag))),
        AthleteAnswer::Results { lifter, rows, prs } => {
            Ok((!rows.is_empty()).then_some(AthleteHistory { lifter, rows, prs }))
        }
    }
}

fn results_count(count: usize) -> String {
    if count == 1 {
        "1 result".to_owned()
    } else {
        format!("{count} results")
    }
}

fn shared_name(
    name: &str,
    lifters: &[LifterChoice],
    other_results: usize,
    flag: LifterFlag,
) -> String {
    let mut lines = vec![format!(
        "\"{name}\" could be more than one lifter. Run again with one of:"
    )];
    for choice in lifters {
        let mut about = vec![results_count(choice.results)];
        if !choice.latest_date.is_empty() {
            about.push(format!("latest {}", us_date(&choice.latest_date)));
        }
        let label = if choice.lifter.label.is_empty() {
            String::new()
        } else {
            format!("{}, ", choice.lifter.label)
        };
        lines.push(format!(
            "  --{} {}  {label}{}",
            flag.long(),
            choice.lifter.id,
            about.join(", ")
        ));
    }
    if other_results > 0 && flag == LifterFlag::Single {
        lines.push(format!(
            "  --other  {} no one lifter holds",
            results_count(other_results)
        ));
    }
    lines.join("\n")
}

pub(crate) async fn unknown_athlete(name: &str) -> anyhow::Error {
    let message = format!("No results found for athlete \"{name}\"");
    let candidates = athlete_candidates(name).await;
    let close = closest(name, &candidates, MAX_SUGGESTIONS);
    if close.is_empty() {
        anyhow!(message)
    } else {
        let list: Vec<String> = close.iter().map(|name| format!("  {name}")).collect();
        anyhow!("{message}\nDid you mean:\n{}", list.join("\n"))
    }
}

pub(crate) fn search_pieces(name: &str) -> Vec<String> {
    let words: Vec<&str> = name.split_whitespace().collect();
    let mut pieces = vec![words.join(" ")];
    if let Some((last, rest)) = words.split_last()
        && let Some(first) = rest.first()
    {
        let prefix: String = last.chars().take(3).collect();
        pieces.push(format!("{} {prefix}", rest.join(" ")));
        pieces.push(last.to_string());
        pieces.push(first.to_string());
    }
    pieces.retain(|piece| piece.chars().count() >= 3);
    pieces.dedup();
    pieces
}

async fn athlete_candidates(name: &str) -> Vec<String> {
    let searches = search_pieces(name).into_iter().map(|piece| async move {
        Ok(query(
            queries::SEARCH,
            &json!({ "query": piece, "includeFederations": HIDDEN_FEDERATIONS }),
        )
        .await
        .ok())
    });
    let Ok(found) = in_order(CONCURRENT_READS, searches).await else {
        return Vec::new();
    };
    let folded_name = fold(name);
    let mut candidates: Vec<String> = Vec::new();
    for search in found.into_iter().flatten() {
        for suggestion in search.suggestions {
            if fold(&suggestion) != folded_name && !candidates.contains(&suggestion) {
                candidates.push(suggestion);
            }
        }
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choice(id: &str, label: &str, results: usize, latest_date: &str) -> LifterChoice {
        LifterChoice {
            lifter: LifterCard {
                id: id.into(),
                name: "Taylor Johnson".into(),
                label: label.into(),
            },
            results,
            latest_date: latest_date.into(),
        }
    }

    fn choose() -> AthleteAnswer {
        AthleteAnswer::Choose {
            name: "Taylor Johnson".into(),
            lifters: vec![
                choice("24655", "Age 18 · Barbell Club", 2, "2025-06-01"),
                choice("20730", "", 1, ""),
            ],
            other_results: 3,
        }
    }

    fn empty() -> AthleteAnswer {
        AthleteAnswer::Results {
            lifter: None,
            rows: Vec::new(),
            prs: PrMarks::default(),
        }
    }

    #[test]
    fn a_shared_name_lists_each_lifter_with_the_flag_that_picks_them() {
        let error = athlete_history(choose(), LifterFlag::Single).unwrap_err();
        assert_eq!(
            error.to_string(),
            "\"Taylor Johnson\" could be more than one lifter. Run again with one of:\n  --lifter 24655  Age 18 · Barbell Club, 2 results, latest Jun 1, 2025\n  --lifter 20730  1 result\n  --other  3 results no one lifter holds"
        );
    }

    #[test]
    fn an_unknown_name_is_left_for_suggestions_unless_a_lifter_was_picked() {
        assert!(
            athlete_history(empty(), LifterFlag::Single)
                .unwrap()
                .is_none()
        );
        assert!(nobody_picked("Ada Lee", &LifterPick::default()).is_none());
        let lifter = LifterPick {
            lifter: Some("20730".into()),
            other: false,
        };
        assert_eq!(
            nobody_picked("Ada Lee", &lifter).unwrap().to_string(),
            "No results found for lifter 20730 of athlete \"Ada Lee\". Run again without the id \
             to see who has that name."
        );
        let others = LifterPick {
            lifter: None,
            other: true,
        };
        assert_eq!(
            nobody_picked("Ada Lee", &others).unwrap().to_string(),
            "No results found for athlete \"Ada Lee\" that no one lifter holds. Run again without \
             --other to see the name's results."
        );
    }

    #[test]
    fn search_pieces_survive_a_typo_in_any_word() {
        assert_eq!(
            search_pieces("Brandon Victorain"),
            ["Brandon Victorain", "Brandon Vic", "Victorain", "Brandon"]
        );
        assert_eq!(search_pieces("Ada"), ["Ada"]);
        assert!(search_pieces("  ").is_empty());
    }
}
