use anyhow::Result;
use clap::Parser;

use crate::commands::group_wrapped::run_compare;
use crate::commands::wrapped::current_year;
use crate::utils::groups::Group;

#[derive(Parser)]
#[command(
    name = "wso-compare",
    after_help = r#"Examples:
  meetcal wso-compare Carolina"#
)]
#[command(about = "Compare a WSO's current calendar year with the previous calendar year")]
pub struct WsoCompareArgs {
    #[arg(help = "Weightlifting State Organization")]
    #[arg(value_parser = crate::utils::filters::parse_name)]
    pub wso: String,
}

pub async fn run(args: WsoCompareArgs) -> Result<()> {
    run_compare(Group::Wso(&args.wso), current_year()).await
}
