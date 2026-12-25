use std::borrow::Cow;
use std::io::{self, Write};
use std::sync::OnceLock;

use clap::ValueEnum;
use serde_json::{Map, Value};

use crate::utils::cell::Cell;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, ValueEnum)]
pub enum Format {
    #[value(help = "Tables for reading in a terminal")]
    #[default]
    Table,
    #[value(
        help = "JSON: a table's rows as an array of objects; a report of several tables as an object keyed by table"
    )]
    Json,
    #[value(
        help = "CSV: one header line and a line per row; several tables are separated by a blank line and a `# <table>` line"
    )]
    Csv,
}

static FORMAT: OnceLock<Format> = OnceLock::new();

pub fn set_format(format: Format) {
    let _ = FORMAT.set(format);
}

pub(crate) fn format() -> Format {
    FORMAT.get().copied().unwrap_or_default()
}

#[derive(Clone, Debug)]
pub(crate) struct Column {
    key: &'static str,
    heading: Option<Cow<'static, str>>,
}

pub(crate) const fn column(key: &'static str, heading: &'static str) -> Column {
    Column {
        key,
        heading: Some(Cow::Borrowed(heading)),
    }
}

pub(crate) const fn export_only(key: &'static str) -> Column {
    Column { key, heading: None }
}

impl Column {
    pub(crate) fn headed(mut self, heading: impl Into<String>) -> Self {
        self.heading = Some(Cow::Owned(heading.into()));
        self
    }

    pub(crate) fn shown_if(self, shown: bool) -> Self {
        if shown { self } else { export_only(self.key) }
    }
}

#[derive(Debug)]
pub(crate) struct Rows {
    columns: Vec<Column>,
    cells: Vec<Vec<Cell>>,
}

impl Rows {
    pub(crate) fn new<const N: usize>(
        columns: [Column; N],
        rows: impl IntoIterator<Item = [Cell; N]>,
    ) -> Self {
        Self {
            columns: columns.into(),
            cells: rows.into_iter().map(Vec::from).collect(),
        }
    }

    pub(crate) fn one<const N: usize>(columns: [Column; N], cells: [Cell; N]) -> Self {
        Self::new(columns, [cells])
    }

    pub(crate) fn names(
        column: Column,
        names: impl IntoIterator<Item = impl Into<String>>,
    ) -> Self {
        Self::new([column], names.into_iter().map(|name| [Cell::text(name)]))
    }

    fn is_empty(&self) -> bool {
        self.cells.is_empty()
    }

    fn keys(&self) -> Vec<&'static str> {
        self.columns.iter().map(|column| column.key).collect()
    }

    fn headings(&self) -> Vec<&str> {
        self.columns
            .iter()
            .filter_map(|column| column.heading.as_deref())
            .collect()
    }

    fn shown_cells<'a>(&'a self, row: &'a [Cell]) -> impl Iterator<Item = &'a str> {
        self.columns
            .iter()
            .zip(row)
            .filter(|(column, _)| column.heading.is_some())
            .map(|(_, cell)| cell.shown())
    }

    fn as_table(&self) -> String {
        let rows = self
            .cells
            .iter()
            .map(|row| self.shown_cells(row).collect())
            .collect();
        drawn(self.headings(), rows).to_string()
    }

    fn as_list(&self) -> String {
        let mut lines = self
            .cells
            .iter()
            .flat_map(|row| self.headings().into_iter().zip(self.shown_cells(row)))
            .map(|(heading, value)| vec![heading, value]);
        let first = lines.next().unwrap_or_default();
        let rest = lines
            .filter(|line| line.iter().all(|part| !part.trim().is_empty()))
            .collect();
        drawn(first, rest).to_string()
    }

    fn to_json(&self) -> Value {
        self.cells
            .iter()
            .map(|row| {
                let fields = self.keys().into_iter().zip(row);
                fields
                    .map(|(key, cell)| (key.to_string(), cell.exported().clone()))
                    .collect::<Map<_, _>>()
            })
            .collect()
    }

    fn to_csv(&self) -> String {
        let lines = self.cells.iter().map(|row| {
            let fields: Vec<String> = row.iter().map(|cell| csv_value(cell.exported())).collect();
            fields.join(",")
        });
        let mut csv = self.keys().join(",") + "\n";
        for line in lines {
            csv.push_str(&line);
            csv.push('\n');
        }
        csv
    }
}

#[expect(
    clippy::disallowed_types,
    reason = "the one place a report's typed cells become a table"
)]
fn drawn(header: Vec<&str>, rows: Vec<Vec<&str>>) -> comfy_table::Table {
    let mut table = comfy_table::Table::new();
    table
        .set_content_arrangement(comfy_table::ContentArrangement::Dynamic)
        .set_header(header)
        .add_rows(rows);
    table
}

struct Section {
    key: String,
    heading: Option<String>,
    rows: Rows,
    shown: Shown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shown {
    Always,
    AsList,
    WithRows,
    Never,
}

#[derive(Default)]
pub(crate) struct Report {
    title: Option<String>,
    sections: Vec<Section>,
    empty_message: Option<String>,
}

impl Report {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn single(key: &str, rows: Rows) -> Self {
        Self::new().table(key, rows)
    }

    pub(crate) fn titled(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }

    pub(crate) fn table(self, key: &str, rows: Rows) -> Self {
        self.section(key, None, rows, Shown::Always)
    }

    pub(crate) fn list(self, key: &str, rows: Rows) -> Self {
        self.section(key, None, rows, Shown::AsList)
    }

    pub(crate) fn headed(self, key: &str, heading: impl Into<String>, rows: Rows) -> Self {
        self.section(key, Some(heading.into()), rows, Shown::Always)
    }

    pub(crate) fn headed_if_any(self, key: &str, heading: impl Into<String>, rows: Rows) -> Self {
        self.section(key, Some(heading.into()), rows, Shown::WithRows)
    }

    pub(crate) fn exported(self, key: &str, rows: Rows) -> Self {
        self.section(key, None, rows, Shown::Never)
    }

    fn section(mut self, key: &str, heading: Option<String>, rows: Rows, shown: Shown) -> Self {
        self.sections.push(Section {
            key: key.to_string(),
            heading,
            rows,
            shown,
        });
        self
    }

    pub(crate) fn when_empty(mut self, message: impl Into<String>) -> Self {
        self.empty_message = Some(message.into());
        self
    }

    fn is_empty(&self) -> bool {
        self.sections.iter().all(|section| section.rows.is_empty())
    }

    pub(crate) fn to_text(&self) -> String {
        if let (true, Some(message)) = (self.is_empty(), &self.empty_message) {
            return message.clone();
        }
        let mut parts = Vec::new();
        parts.extend(self.title.clone());
        for section in &self.sections {
            let drawn = match section.shown {
                Shown::Never => continue,
                Shown::WithRows if section.rows.is_empty() => continue,
                Shown::Always | Shown::WithRows => section.rows.as_table(),
                Shown::AsList => section.rows.as_list(),
            };
            parts.extend(section.heading.clone());
            parts.push(drawn);
        }
        parts.join("\n")
    }

    #[cfg(test)]
    pub(crate) fn export_keys(&self) -> std::collections::BTreeMap<String, Vec<String>> {
        self.sections
            .iter()
            .map(|section| {
                let keys = section.rows.keys().into_iter().map(String::from);
                (section.key.clone(), keys.collect())
            })
            .collect()
    }

    pub(crate) fn to_json(&self) -> Value {
        if let [only_table] = self.sections.as_slice() {
            return only_table.rows.to_json();
        }
        self.sections
            .iter()
            .map(|section| (section.key.clone(), section.rows.to_json()))
            .collect::<Map<_, _>>()
            .into()
    }

    pub(crate) fn to_csv(&self) -> String {
        let several = self.sections.len() > 1;
        self.sections
            .iter()
            .map(|section| {
                let csv = section.rows.to_csv();
                if several {
                    format!("# {}\n{csv}", section.key)
                } else {
                    csv
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

pub(crate) fn emit(report: Report) {
    crate::utils::progress::stop_waiting_line();
    let mut stdout = io::stdout().lock();
    let written = write(&mut stdout, &report, format()).and_then(|()| stdout.flush());
    if let Err(error) = written {
        if error.kind() == io::ErrorKind::BrokenPipe {
            std::process::exit(0);
        }
        eprintln!("Error: could not write the output: {error}");
        std::process::exit(1);
    }
}

pub(crate) fn write(out: &mut impl Write, report: &Report, format: Format) -> io::Result<()> {
    match format {
        Format::Table => writeln!(out, "{}", report.to_text()),
        Format::Json => writeln!(
            out,
            "{}",
            serde_json::to_string_pretty(&report.to_json()).unwrap_or_else(|_| "null".into())
        ),
        Format::Csv => write!(out, "{}", report.to_csv()),
    }
}

fn csv_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => csv_field(text),
        other @ (Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_)) => {
            other.to_string()
        }
    }
}

fn csv_field(value: &str) -> String {
    let value = value.replace("\r\n", " ").replace(['\r', '\n'], " ");
    if value.contains([',', '"']) || value.starts_with(' ') || value.ends_with(' ') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::title_case::is_title_case;
    use serde_json::json;

    const MEET: [Column; 1] = [column("meet", "Meet")];

    fn meets(names: &[&str]) -> Rows {
        Rows::new(MEET, names.iter().map(|name| [Cell::text(*name)]))
    }

    fn athletes() -> Rows {
        Rows::one([column("athletes", "Athletes")], [Cell::count(3)])
    }

    fn headings(source: &str) -> Vec<String> {
        source
            .split("column(")
            .skip(1)
            .filter_map(|call| {
                let (_, rest) = call.trim_start().strip_prefix('"')?.split_once('"')?;
                let heading = rest.strip_prefix(',')?.trim_start().strip_prefix('"')?;
                Some(heading.split_once('"')?.0.replace("\\n", " "))
            })
            .collect()
    }

    fn sources(folder: &std::path::Path, found: &mut Vec<String>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, found);
            } else {
                found.push(std::fs::read_to_string(path).unwrap());
            }
        }
    }

    #[test]
    fn every_table_heading_is_in_title_case() {
        let mut files = Vec::new();
        sources(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        let headings = files
            .iter()
            .flat_map(|file| headings(file))
            .collect::<Vec<_>>();
        assert!(headings.len() > 100, "read only {}", headings.len());
        let sentence_case = headings
            .iter()
            .filter(|heading| !is_title_case(heading))
            .collect::<Vec<_>>();
        assert!(sentence_case.is_empty(), "{sentence_case:?}");
        assert!(!is_title_case("Weight classes"));
    }

    #[test]
    fn a_club_named_no_and_a_platform_named_42_export_as_text() {
        let report = Report::single(
            "start_list",
            Rows::one(
                [column("club", "Club"), column("platform", "Platform")],
                [Cell::text("No"), Cell::text("42")],
            ),
        );
        assert_eq!(
            report.to_json(),
            json!([{ "club": "No", "platform": "42" }])
        );
        assert_eq!(report.to_csv(), "club,platform\nNo,42\n");
    }

    #[test]
    fn one_table_is_an_array_and_several_an_object() {
        assert_eq!(
            Report::single("meets", meets(&["A"])).to_json(),
            json!([{ "meet": "A" }])
        );
        let two = Report::new()
            .table("summary", athletes())
            .table("meets", meets(&["A"]));
        assert_eq!(
            two.to_json(),
            json!({ "summary": [{ "athletes": 3 }], "meets": [{ "meet": "A" }] })
        );
    }

    #[test]
    fn a_table_shows_what_reads_well_and_an_export_carries_the_values() {
        let report = Report::single(
            "records",
            Rows::one(
                [
                    column("snatch", "Snatch"),
                    export_only("snatch_holder"),
                    column("registered", "Registered"),
                    column("adaptive", "Adaptive"),
                ],
                [
                    Cell::number(130.0).shown_as("130\nLift, Ada"),
                    Cell::text("Lift, Ada"),
                    Cell::missing().shown_as("—"),
                    Cell::yes_no(true),
                ],
            ),
        );
        let text = report.to_text();
        for shown in ["| Snatch ", "| 130 ", "| Lift, Ada ", "| — ", "| Yes "] {
            assert!(text.contains(shown), "{text}");
        }
        assert!(!text.contains("holder"), "{text}");
        assert_eq!(
            report.to_json(),
            json!([{
                "snatch": 130, "snatch_holder": "Lift, Ada", "registered": null, "adaptive": true
            }])
        );
        assert_eq!(
            report.to_csv(),
            "snatch,snatch_holder,registered,adaptive\n130,\"Lift, Ada\",,true\n"
        );
    }

    #[test]
    fn a_column_left_out_of_the_table_is_still_exported() {
        let columns = |shown| [column("gold", "Gold").shown_if(shown), MEET[0].clone()];
        let report = |shown| {
            let cells = [Cell::missing(), Cell::text("A")];
            Report::single("years", Rows::one(columns(shown), cells))
        };
        assert!(report(true).to_text().contains("Gold"));
        assert!(!report(false).to_text().contains("Gold"));
        assert_eq!(report(true).to_json(), report(false).to_json());
    }

    #[test]
    fn a_list_puts_each_column_on_a_line_and_leaves_blank_ones_out() {
        let report = Report::new().list(
            "meet",
            Rows::one(
                [
                    column("meet", "Meet"),
                    column("start_date", "Dates"),
                    export_only("end_date"),
                    column("venue", "Venue"),
                ],
                [
                    Cell::text("Ohio Open"),
                    Cell::text("2026-06-20").shown_as("Jun 20 – 21, 2026"),
                    Cell::text("2026-06-21"),
                    Cell::missing(),
                ],
            ),
        );
        let text = report.to_text();
        assert!(text.contains("| Meet  | Ohio Open "), "{text}");
        assert!(text.contains("| Dates | Jun 20 – 21, 2026 "), "{text}");
        assert!(!text.contains("Venue"), "{text}");
        assert_eq!(report.to_json()[0]["venue"], Value::Null);
        assert_eq!(report.to_json()[0]["end_date"], "2026-06-21");
    }

    #[test]
    fn optional_tables_are_always_exported_but_shown_only_with_rows() {
        let report = Report::new()
            .headed("summary", "SUMMARY", athletes())
            .headed_if_any("medals", "MEDALS", meets(&[]));
        assert_eq!(
            report.to_json(),
            json!({ "summary": [{ "athletes": 3 }], "medals": [] })
        );
        assert_eq!(
            report.to_csv(),
            "# summary\nathletes\n3\n\n# medals\nmeet\n"
        );
        assert!(!report.to_text().contains("MEDALS"));
    }

    #[test]
    fn tables_wrap_to_the_width_they_are_given() {
        let long = "A meet name long enough to need wrapping in a narrow terminal";
        let mut table = drawn(vec!["Meet", "Dates"], vec![vec![long, "Jun 1"]]);
        let text = table.set_width(40).to_string();
        assert!(text.lines().count() > 3, "{text}");
        assert!(
            text.lines().all(|line| line.chars().count() <= 40),
            "{text}"
        );
    }

    #[test]
    fn write_reports_a_closed_pipe() {
        struct Closed;
        impl Write for Closed {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let report = Report::single("meets", meets(&["A"]));
        let error = write(&mut Closed, &report, Format::Csv).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
    }

    #[test]
    fn text_keeps_titles_headings_and_the_empty_message() {
        let report = Report::new()
            .titled("TITLE")
            .headed("a", "HEADING", athletes());
        let text = report.to_text();
        assert!(text.starts_with("TITLE\nHEADING\n"));
        let empty = Report::single("meets", meets(&[])).when_empty("No meets.");
        assert_eq!(empty.to_text(), "No meets.");
        assert_eq!(empty.to_json(), json!([]));
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use meetcal_wire::testing::fuzz_config;
    use proptest::prelude::*;

    fn read_csv(text: &str) -> Vec<Vec<String>> {
        let mut rows = Vec::new();
        let mut row = Vec::new();
        let mut field = String::new();
        let mut quoted = false;
        let mut characters = text.chars().peekable();
        while let Some(character) = characters.next() {
            match (quoted, character) {
                (true, '"') if characters.peek() == Some(&'"') => {
                    characters.next();
                    field.push('"');
                }
                (true, '"') => quoted = false,
                (true, other) => field.push(other),
                (false, '"') => quoted = true,
                (false, ',') => row.push(std::mem::take(&mut field)),
                (false, '\n' | '\r') => {
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                    if character == '\r' && characters.peek() == Some(&'\n') {
                        characters.next();
                    }
                }
                (false, other) => field.push(other),
            }
        }
        rows
    }

    proptest! {
        #![proptest_config(fuzz_config())]

        #[test]
        fn every_csv_cell_reads_back_as_one_field_on_its_row(
            rows in prop::collection::vec(prop::collection::vec(".{0,12}", 2), 0..6),
        ) {
            let columns = [column("name", "Name"), column("note", "Note")];
            let cells = rows.iter().map(|row| [Cell::text(&row[0]), Cell::text(&row[1])]);
            let csv = Report::single("rows", Rows::new(columns, cells)).to_csv();
            let read = read_csv(&csv);
            prop_assert_eq!(read.len(), rows.len() + 1, "{:?}", csv);
            for (written, read) in rows.iter().zip(read.iter().skip(1)) {
                prop_assert_eq!(read.len(), 2, "{:?}", csv);
                for (written, read) in written.iter().zip(read) {
                    let one_line = written.trim().replace("\r\n", " ").replace(['\r', '\n'], " ");
                    prop_assert_eq!(read, &one_line);
                }
            }
        }
    }
}
