use anyhow::Result;
use clap::Parser;

use crate::commands::group_wrapped::run_wrapped;
use crate::commands::wrapped::current_year;
use crate::utils::groups::Group;

#[derive(Parser)]
#[command(
    name = "club-wrapped",
    after_help = r#"Examples:
  meetcal club-wrapped "Columbus Weightlifting"
  meetcal club-wrapped "Columbus Weightlifting" --year 2025"#
)]
#[command(about = "Show a club's calendar year in lifting")]
pub struct ClubWrappedArgs {
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub club: String,

    #[arg(help = "Calendar year to summarize (defaults to the current year)")]
    #[arg(long, short = 'y', value_parser = crate::utils::filters::parse_year)]
    pub year: Option<i32>,
}

pub async fn run(args: ClubWrappedArgs) -> Result<()> {
    run_wrapped(
        Group::Club(&args.club),
        args.year.unwrap_or_else(current_year),
    )
    .await
}
