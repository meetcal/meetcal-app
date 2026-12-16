use anyhow::Result;
use clap::Parser;
use meetcal::parser::{Cli, Commands};
use meetcal::run;
use meetcal::utils::{progress, update_notice};

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    meetcal::utils::output::set_format(cli.format);

    let notice = if matches!(cli.command, Commands::Upgrade(_)) {
        None
    } else {
        update_notice::start()
    };
    if !matches!(
        cli.command,
        Commands::Login(_) | Commands::Logout(_) | Commands::Upgrade(_)
    ) {
        progress::start_waiting_line();
    }
    let result = run(cli.command).await;
    progress::stop_waiting_line();
    if let Some(notice) = notice {
        notice.finish().await;
    }
    result
}
