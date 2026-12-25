pub mod adaptive_records;
pub mod attendance;
pub mod clubs;
pub mod compare;
pub mod elite;
pub mod group_compare;
pub mod group_results;
pub mod group_trends;
pub mod group_wrapped;
pub mod h2h;
pub mod intl_rankings;
pub mod leaderboard;
pub mod login;
pub mod meet;
pub mod meet_info;
pub mod meet_results;
pub mod meets;
pub mod nat_ranking_year;
pub mod nat_rankings;
pub mod progress;
pub mod qual_totals;
pub mod qualify;
pub mod records;
pub mod schedule;
pub mod search;
pub mod standards;
pub mod upgrade;
pub mod wrapped;
pub mod wso_records;
pub mod wsos;

#[cfg(test)]
mod export_keys;

#[cfg(test)]
mod tests {
    const TEST_ONLY: &[&str] = &["export_keys.rs", "mod.rs"];

    fn command_modules() -> Vec<(String, String)> {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/src/commands");
        std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .map(|path| {
                let name = path.file_name().unwrap().to_str().unwrap().to_string();
                let source = std::fs::read_to_string(&path).unwrap();
                let source = source.replace("#[cfg(test)]\npub(crate) mod ", "#[cfg(test)]\nmod ");
                let code = source.split("#[cfg(test)]\nmod ").next().unwrap();
                (name, code.to_string())
            })
            .filter(|(name, _)| !TEST_ONLY.contains(&name.as_str()))
            .collect()
    }

    #[test]
    fn no_command_is_a_library_for_another() {
        for (name, code) in command_modules() {
            for sideways in ["crate::commands", "super::"] {
                assert!(
                    !code.contains(sideways),
                    "commands/{name} reads another command: move what they share to utils/"
                );
            }
        }
    }

    #[test]
    fn every_answer_a_command_parses_is_a_type_in_types() {
        for (name, code) in command_modules() {
            assert!(
                !code.contains("Deserialize"),
                "commands/{name} declares an answer type: declare it in types/"
            );
        }
    }
}
