pub mod commands;
#[cfg(test)]
mod fuzz_config;
pub mod parser;
#[cfg(test)]
mod server_limits;
#[cfg(test)]
mod title_case;
pub mod types;
pub mod utils;

use parser::Commands;
pub async fn run(command: Commands) -> anyhow::Result<()> {
    match command {
        Commands::AdaptiveRecords(args) => commands::adaptive_records::run(args).await?,
        Commands::Attendance(args) => commands::attendance::run(args).await?,
        Commands::ClubCompare(args) => commands::group_compare::run_club(args).await?,
        Commands::ClubResults(args) => commands::group_results::run_club(args).await?,
        Commands::ClubTrends(args) => commands::group_trends::run_club(args).await?,
        Commands::ClubWrapped(args) => commands::group_wrapped::run_club(args).await?,
        Commands::Clubs(args) => commands::clubs::run(args).await?,
        Commands::Compare(args) => commands::compare::run(args).await?,
        Commands::H2h(args) => commands::h2h::run(args).await?,
        Commands::IntlRankings(args) => commands::intl_rankings::run(args).await?,
        Commands::Elite(args) => commands::elite::run(args).await?,
        Commands::Leaderboard(args) => commands::leaderboard::run(args).await?,
        Commands::Login(args) => commands::login::run_login(args).await?,
        Commands::Logout(args) => commands::login::run_logout(args).await?,
        Commands::Meet(args) => commands::meet::run(args).await?,
        Commands::MeetInfo(args) => commands::meet_info::run(args).await?,
        Commands::MeetResults(args) => commands::meet_results::run(args).await?,
        Commands::Meets(args) => commands::meets::run(args).await?,
        Commands::NatRankings(args) => commands::nat_rankings::run(args).await?,
        Commands::NatRankingYear(args) => commands::nat_ranking_year::run(args).await?,
        Commands::Progress(args) => commands::progress::run(args).await?,
        Commands::QualifyingTotals(args) => commands::qual_totals::run(args).await?,
        Commands::Qualify(args) => commands::qualify::run(args).await?,
        Commands::Records(args) => commands::records::run(args).await?,
        Commands::Schedule(args) => commands::schedule::run(args).await?,
        Commands::Search(args) => commands::search::run(args).await?,
        Commands::Standards(args) => commands::standards::run(args).await?,
        Commands::Upgrade(args) => commands::upgrade::run(args).await?,
        Commands::Wrapped(args) => commands::wrapped::run(args).await?,
        Commands::Wso(args) => commands::group_results::run_wso(args).await?,
        Commands::WsoCompare(args) => commands::group_compare::run_wso(args).await?,
        Commands::WsoRecords(args) => commands::wso_records::run(args).await?,
        Commands::WsoTrends(args) => commands::group_trends::run_wso(args).await?,
        Commands::WsoWrapped(args) => commands::group_wrapped::run_wso(args).await?,
        Commands::Wsos(args) => commands::wsos::run(args).await?,
    }

    Ok(())
}
