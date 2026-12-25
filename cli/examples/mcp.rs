use anyhow::{Context, Result, bail, ensure};
use clap::{Arg, ArgAction, Command, CommandFactory, Parser};
use meetcal::{
    parser::Cli,
    utils::{backend, output},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::any::TypeId;

const VERSION_MARK: &str = concat!("report-worker-version=", env!("CARGO_PKG_VERSION"), ";");

fn version() -> Option<&'static str> {
    std::hint::black_box(VERSION_MARK)
        .strip_suffix(';')?
        .split_once('=')
        .map(|(_, version)| version)
}

fn data_commands() -> impl Iterator<Item = Command> {
    let mut root = Cli::command().disable_help_subcommand(true);
    root.build();
    root.get_subcommands()
        .filter(|cmd| !meetcal::parser::NON_REPORTS.contains(&cmd.get_name()))
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
}

fn fields(cmd: &Command) -> impl Iterator<Item = &Arg> {
    cmd.get_arguments()
        .filter(|arg| !matches!(arg.get_action(), ArgAction::Help | ArgAction::Version))
}

fn kind(arg: &Arg) -> &'static str {
    let id = arg.get_value_parser().type_id();
    if matches!(arg.get_action(), ArgAction::Append) {
        "array"
    } else if matches!(arg.get_action(), ArgAction::SetTrue) {
        "boolean"
    } else if id == TypeId::of::<i32>() || id == TypeId::of::<u32>() {
        "integer"
    } else {
        "string"
    }
}

fn property(arg: &Arg) -> Value {
    let mut schema = Map::new();
    let description = arg.get_help().map(ToString::to_string).unwrap_or_default();
    schema.insert("type".into(), json!(kind(arg)));
    schema.insert("description".into(), json!(description));
    if kind(arg) == "array" {
        schema.insert("items".into(), json!({"type":"string"}));
        if arg.is_required_set() {
            schema.insert("minItems".into(), json!(1));
        }
    }
    let choices = arg.get_possible_values();
    if arg.get_value_parser().type_id() == TypeId::of::<meetcal::commands::elite::Method>()
        && let Some(methods) = meetcal::commands::elite::scoring_options(arg.get_id().as_str())
    {
        schema.insert("enum".into(), json!(methods));
    } else if !choices.is_empty() {
        schema.insert(
            "enum".into(),
            json!(choices.iter().map(|v| v.get_name()).collect::<Vec<_>>()),
        );
    }
    if arg.get_id() == "format" {
        schema.insert("default".into(), json!("json"));
        schema.insert("description".into(), json!("Report format"));
    } else if let Some(value) = arg.get_default_values().first().and_then(|v| v.to_str()) {
        let default = match kind(arg) {
            "integer" | "boolean" => serde_json::from_str(value).ok(),
            _ => Some(json!(value)),
        };
        if let Some(default) = default {
            schema.insert("default".into(), default);
        }
    }
    Value::Object(schema)
}

fn tool(cmd: Command) -> Value {
    let properties: Map<_, _> = fields(&cmd)
        .map(|a| (a.get_id().to_string(), property(a)))
        .collect();
    let required: Vec<_> = fields(&cmd)
        .filter(|a| a.is_required_set())
        .map(|a| a.get_id().as_str())
        .collect();
    json!({"name":cmd.get_name(),"description":cmd.get_about().map(ToString::to_string),
        "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
        "annotations":{"readOnlyHint":true}})
}

fn values(arg: &Arg, value: &Value) -> Result<Vec<String>> {
    match (kind(arg), value) {
        ("array", Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .context("Expected a list of strings")
            })
            .collect(),
        ("boolean", Value::Bool(enabled)) => Ok(if *enabled {
            vec![String::new()]
        } else {
            vec![]
        }),
        ("integer", v) if v.is_i64() => Ok(vec![v.to_string()]),
        ("string", Value::String(s)) => Ok(vec![s.clone()]),
        _ => bail!("Invalid {}. Expected {}", arg.get_id(), kind(arg)),
    }
}

fn parse(name: &str, mut args: Map<String, Value>) -> Result<Cli> {
    let cmd = data_commands()
        .find(|c| c.get_name() == name)
        .context("Unknown data tool")?;
    let mut argv = vec!["meetcal".to_owned(), name.to_owned()];
    let mut positional = Vec::new();
    args.entry("format").or_insert(json!("json"));
    for arg in fields(&cmd) {
        let Some(value) = args.remove(arg.get_id().as_str()) else {
            continue;
        };
        for item in values(arg, &value)? {
            if let Some(flag) = arg.get_long() {
                argv.push(if kind(arg) == "boolean" {
                    format!("--{flag}")
                } else {
                    format!("--{flag}={item}")
                });
            } else {
                positional.push(item);
            }
        }
    }
    ensure!(args.is_empty(), "Unknown tool argument");
    if !positional.is_empty() {
        argv.push("--".into());
        argv.extend(positional);
    }
    Ok(Cli::try_parse_from(argv)?)
}

#[derive(Deserialize)]
struct Request {
    request: Call,
    pass: Option<String>,
}

#[derive(Deserialize)]
struct Call {
    name: Option<String>,
    #[serde(default)]
    arguments: Map<String, Value>,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let request: Request = serde_json::from_reader(std::io::stdin().lock())?;
    let Some(name) = request.request.name else {
        println!(
            "{}",
            json!({"version":version(),"tools":data_commands().map(tool).collect::<Vec<_>>()})
        );
        return Ok(());
    };
    let cli = parse(&name, request.request.arguments)?;
    backend::set_hosted_access(request.pass)?;
    output::set_format(cli.format);
    meetcal::run(cli.command).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use meetcal::parser::Commands;
    use std::collections::BTreeSet;

    #[test]
    fn tools_match_every_exported_report_and_only_reports() -> Result<()> {
        let fixtures: Map<String, Value> =
            serde_json::from_str(include_str!("../tests/fixtures/export_keys.json"))?;
        let names: BTreeSet<_> = fixtures
            .keys()
            .filter_map(|k| k.split_whitespace().next())
            .map(str::to_owned)
            .collect();
        let tools: BTreeSet<_> = data_commands()
            .map(|cmd| cmd.get_name().to_owned())
            .collect();
        assert_eq!(names, tools);
        for cmd in data_commands() {
            let schema = tool(cmd.clone());
            assert_eq!(
                schema["inputSchema"]["properties"]["format"]["default"],
                "json"
            );
            if cmd.get_name() == "elite" {
                assert_eq!(
                    schema["inputSchema"]["properties"]["youth"]["enum"],
                    json!(["percent-a", "sinclair"])
                );
            }
            for field in fields(&cmd) {
                assert!(field.is_positional() || field.get_long().is_some());
                assert!(!schema["inputSchema"]["properties"][field.get_id().as_str()].is_null());
            }
        }
        Ok(())
    }

    #[test]
    fn the_catalog_names_the_version_the_installer_reads_from_the_file() {
        assert_eq!(version(), Some(env!("CARGO_PKG_VERSION")));
    }

    fn call(name: &str, args: Value) -> Result<Cli> {
        parse(name, args.as_object().context("object")?.clone())
    }

    #[test]
    fn preserves_repeated_arguments_flags_and_format() -> Result<()> {
        let cli = call(
            "attendance",
            json!({"words":["ohio","wso"],"exclude":["junior","youth"]}),
        )?;
        assert_eq!(cli.format, output::Format::Json);
        let Commands::Attendance(args) = cli.command else {
            bail!("attendance")
        };
        assert_eq!(args.words, ["ohio", "wso"]);
        assert_eq!(args.exclude, ["junior", "youth"]);
        let cli = call(
            "meet",
            json!({"name":"--help","session_number":2,"no_bests":true,"format":"csv"}),
        )?;
        assert_eq!(cli.format, output::Format::Csv);
        let Commands::Meet(args) = cli.command else {
            bail!("meet")
        };
        assert_eq!(args.name, "--help");
        assert_eq!(args.session_number, Some(2));
        assert!(args.no_bests);
        Ok(())
    }

    #[test]
    fn rejects_admin_commands_bad_types_and_conflicting_filters() {
        for name in ["login", "logout", "upgrade", "help", "missing"] {
            assert!(call(name, json!({})).is_err());
        }
        for args in [
            json!({"limit":"1"}),
            json!({"club":"A","wso":"B"}),
            json!({"from":"2026-01-01"}),
            json!({"pass":"secret"}),
        ] {
            assert!(call("leaderboard", args).is_err());
        }
    }
}
