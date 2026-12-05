use crate::utils::format::NO_VALUE;
use std::io::{self, Write};
use std::sync::OnceLock;

use clap::ValueEnum;
use comfy_table::{ContentArrangement, Table};
use serde_json::{Map, Value};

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

pub(crate) struct Section {
    pub(crate) key: String,
    pub(crate) heading: Option<String>,
    pub(crate) table: Table,
    pub(crate) data: Option<Table>,
    pub(crate) shown: Shown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shown {
    Always,
    WithRows,
    Never,
}

#[derive(Default)]
pub(crate) struct Report {
    pub(crate) title: Option<String>,
    pub(crate) sections: Vec<Section>,
    pub(crate) empty_message: Option<String>,
}

impl Report {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn single(key: &str, table: Table) -> Self {
        Self::new().table(key, table)
    }

    pub(crate) fn titled(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }

    pub(crate) fn table(self, key: &str, table: Table) -> Self {
        self.section(key, None, table, None, Shown::Always)
    }

    pub(crate) fn headed(self, key: &str, heading: impl Into<String>, table: Table) -> Self {
        self.section(key, Some(heading.into()), table, None, Shown::Always)
    }

    pub(crate) fn table_with_data(self, key: &str, table: Table, data: Table) -> Self {
        self.section(key, None, table, Some(data), Shown::Always)
    }

    pub(crate) fn headed_with_data(
        self,
        key: &str,
        heading: impl Into<String>,
        table: Table,
        data: Table,
    ) -> Self {
        self.section(key, Some(heading.into()), table, Some(data), Shown::Always)
    }

    pub(crate) fn headed_if_any(self, key: &str, heading: impl Into<String>, table: Table) -> Self {
        self.section(key, Some(heading.into()), table, None, Shown::WithRows)
    }

    pub(crate) fn exported(self, key: &str, table: Table) -> Self {
        self.section(key, None, table, None, Shown::Never)
    }

    fn section(
        mut self,
        key: &str,
        heading: Option<String>,
        mut table: Table,
        data: Option<Table>,
        shown: Shown,
    ) -> Self {
        table.set_content_arrangement(ContentArrangement::Dynamic);
        self.sections.push(Section {
            key: key.to_string(),
            heading,
            table,
            data,
            shown,
        });
        self
    }

    pub(crate) fn when_empty(mut self, message: impl Into<String>) -> Self {
        self.empty_message = Some(message.into());
        self
    }

    fn is_empty(&self) -> bool {
        self.sections
            .iter()
            .all(|section| section.table.row_iter().next().is_none())
    }

    pub(crate) fn to_text(&self) -> String {
        if let (true, Some(message)) = (self.is_empty(), &self.empty_message) {
            return message.clone();
        }
        let mut parts = Vec::new();
        if let Some(title) = &self.title {
            parts.push(title.clone());
        }
        for section in &self.sections {
            let has_rows = section.table.row_iter().next().is_some();
            if section.shown == Shown::Never || (section.shown == Shown::WithRows && !has_rows) {
                continue;
            }
            if let Some(heading) = &section.heading {
                parts.push(heading.clone());
            }
            parts.push(section.table.to_string());
        }
        parts.join("\n")
    }

    #[cfg(test)]
    pub(crate) fn export_keys(&self) -> std::collections::BTreeMap<String, Vec<String>> {
        self.sections
            .iter()
            .map(|section| (section.key.clone(), headers(export_table(section))))
            .collect()
    }

    pub(crate) fn to_json(&self) -> Value {
        if let [only_table] = self.sections.as_slice() {
            return Value::Array(rows(export_table(only_table)));
        }
        let mut object = Map::new();
        for section in &self.sections {
            object.insert(
                section.key.clone(),
                Value::Array(rows(export_table(section))),
            );
        }
        Value::Object(object)
    }

    pub(crate) fn to_csv(&self) -> String {
        let several = self.sections.len() > 1;
        self.sections
            .iter()
            .map(|section| {
                let csv = csv_table(export_table(section));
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

pub(crate) fn list(header: &str, values: impl IntoIterator<Item = impl Into<String>>) -> Table {
    let mut table = Table::new();
    table.set_header(vec![header]);
    for value in values {
        table.add_row(vec![value.into()]);
    }
    table
}

fn export_table(section: &Section) -> &Table {
    section.data.as_ref().unwrap_or(&section.table)
}

fn headers(table: &Table) -> Vec<String> {
    table
        .header()
        .map(|header| {
            header
                .cell_iter()
                .map(|cell| key(&cell.content()))
                .collect()
        })
        .unwrap_or_default()
}

fn cells(table: &Table) -> Vec<Vec<String>> {
    table
        .row_iter()
        .map(|row| row.cell_iter().map(|cell| cell.content()).collect())
        .collect()
}

fn rows(table: &Table) -> Vec<Value> {
    let headers = headers(table);
    cells(table)
        .into_iter()
        .map(|row| {
            let mut object = Map::new();
            for (index, cell) in row.into_iter().enumerate() {
                let name = headers
                    .get(index)
                    .cloned()
                    .unwrap_or_else(|| format!("column_{}", index + 1));
                let cell = export_value(&name, &cell);
                object.insert(name, cell);
            }
            Value::Object(object)
        })
        .collect()
}

fn export_value(name: &str, cell: &str) -> Value {
    let holds_weight_classes = name.contains("class");
    let exported = value(cell);
    if holds_weight_classes && !exported.is_null() {
        text_value(cell)
    } else {
        exported
    }
}

fn csv_table(table: &Table) -> String {
    let headers = headers(table);
    let mut lines = vec![
        headers
            .iter()
            .map(|h| csv_field(h))
            .collect::<Vec<_>>()
            .join(","),
    ];
    for row in cells(table) {
        lines.push(
            row.iter()
                .enumerate()
                .map(|(index, cell)| {
                    let name = headers.get(index).map(String::as_str).unwrap_or_default();
                    csv_field(&csv_value(name, cell))
                })
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    lines.join("\n") + "\n"
}

fn csv_value(name: &str, cell: &str) -> String {
    match export_value(name, cell) {
        Value::Null => String::new(),
        Value::String(text) => text,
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

fn without_parenthesised_notes(header: &str) -> String {
    let mut depth = 0usize;
    header
        .chars()
        .filter(|c| match c {
            '(' => {
                depth += 1;
                false
            }
            ')' => {
                depth = depth.saturating_sub(1);
                false
            }
            _ => depth == 0,
        })
        .collect()
}

pub(crate) fn key(header: &str) -> String {
    let mut key = String::new();
    for c in without_parenthesised_notes(header).chars() {
        if c == '&' {
            continue;
        }
        if c.is_alphanumeric() {
            key.extend(c.to_lowercase());
        } else if !key.is_empty() && !key.ends_with('_') {
            key.push('_');
        }
    }
    key.trim_end_matches('_').to_string()
}

fn text_value(cell: &str) -> Value {
    let text = cell.trim();
    if text.is_empty() {
        Value::Null
    } else {
        Value::String(text.to_string())
    }
}

pub(crate) fn value(cell: &str) -> Value {
    let text = cell.trim();
    if text.is_empty()
        || text.eq_ignore_ascii_case("n/a")
        || matches!(text, NO_VALUE | "–" | "-" | "?")
    {
        return Value::Null;
    }
    match text {
        "true" | "Yes" => return Value::Bool(true),
        "false" | "No" => return Value::Bool(false),
        _ => {}
    }
    let number = text
        .strip_suffix("kg")
        .or_else(|| text.strip_suffix('%'))
        .unwrap_or(text)
        .trim()
        .trim_start_matches('+');
    if let Ok(number) = number.parse::<f64>()
        && number.is_finite()
        && !number.is_nan()
        && !text.contains(' ')
    {
        if number.fract() == 0.0 && number.abs() < 9e15 {
            return Value::from(number as i64);
        }
        return Value::from(number);
    }
    Value::String(text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn table(header: &[&str], rows: &[&[&str]]) -> Table {
        let mut table = Table::new();
        table.set_header(header.to_vec());
        for row in rows {
            table.add_row(row.to_vec());
        }
        table
    }

    #[test]
    fn keys_are_snake_case() {
        assert_eq!(key("% Difference"), "difference");
        assert_eq!(key("Lifters With Results"), "lifters_with_results");
        assert_eq!(key("Q-points"), "q_points");
    }

    #[test]
    fn clean_and_jerk_has_one_key_however_the_header_spells_it() {
        assert_eq!(key("C&J"), "cj");
        assert_eq!(key("CJ"), "cj");
        assert_eq!(key("Best C&J"), "best_cj");
        assert_eq!(key("C&J Make Rate"), key("CJ Make Rate"));
    }

    #[test]
    fn a_parenthesised_note_in_a_header_is_not_part_of_its_key() {
        assert_eq!(key("Sinclair (2021-24)"), "sinclair");
        assert_eq!(key("Best Sinclair (2021-24)"), "best_sinclair");
        assert_eq!(key("Sinclair (2025-28)"), key("Sinclair (2021-24)"));
        assert_eq!(key("Top Meet (Best Total)"), "top_meet");
        assert_eq!(key("Past-year bests\n(Sn / CJ / Total)"), "past_year_bests");
    }

    #[test]
    fn cells_become_numbers_nulls_or_text() {
        assert_eq!(value("142.5"), json!(142.5));
        assert_eq!(value("74kg"), json!(74));
        assert_eq!(value("83.3%"), json!(83.3));
        assert_eq!(value("+12kg"), json!(12));
        assert_eq!(value("-103"), json!(-103));
        assert_eq!(value("N/A"), Value::Null);
        assert_eq!(value(""), Value::Null);
        assert_eq!(value("Jun 20, 2026"), json!("Jun 20, 2026"));
        assert_eq!(value("2026"), json!(2026));
        assert_eq!(value("95 / 120 / 215"), json!("95 / 120 / 215"));
    }

    #[test]
    fn one_table_is_an_array_and_several_an_object() {
        let one = Report::single(
            "meets",
            table(&["Meet", "Athletes", "Class"], &[&["A", "12", "60kg"]]),
        );
        assert_eq!(
            one.to_json(),
            json!([{ "meet": "A", "athletes": 12, "class": "60kg" }])
        );

        let two = Report::new()
            .table("summary", table(&["Meets"], &[&["3"]]))
            .table("lifts", table(&["Best Total"], &[&["215kg"]]));
        assert_eq!(
            two.to_json(),
            json!({ "summary": [{ "meets": 3 }], "lifts": [{ "best_total": 215 }] })
        );
    }

    #[test]
    fn csv_quotes_what_needs_it_and_exports_data_tables() {
        let shown = table(&["Snatch"], &[&["130\nAda\nJun 1, 2025"]]);
        let data = table(&["Snatch", "Snatch Holder"], &[&["130", "Lift, Ada"]]);
        let report = Report::new().table_with_data("records", shown, data);
        assert_eq!(report.to_csv(), "snatch,snatch_holder\n130,\"Lift, Ada\"\n");
    }

    #[test]
    fn csv_carries_the_values_json_does() {
        let report = Report::single(
            "editions",
            table(
                &[
                    "Registered",
                    "Lifters",
                    "Adaptive",
                    "Lifted",
                    "Change",
                    "Meet",
                ],
                &[&["—", "174", "Yes", "620kg", "N/A", "Ohio Open"]],
            ),
        );
        assert_eq!(
            report.to_csv(),
            "registered,lifters,adaptive,lifted,change,meet\n,174,true,620,,Ohio Open\n"
        );
    }

    #[test]
    fn weight_classes_are_text_in_csv_as_in_json() {
        let report = Report::single(
            "records",
            table(
                &["Class", "Snatch"],
                &[&["60kg", "126kg"], &["110+kg", "190"]],
            ),
        );
        assert_eq!(
            report.to_json(),
            json!([
                { "class": "60kg", "snatch": 126 },
                { "class": "110+kg", "snatch": 190 },
            ])
        );
        assert_eq!(report.to_csv(), "class,snatch\n60kg,126\n110+kg,190\n");
    }

    #[test]
    fn a_placeholder_in_a_weight_class_column_is_null_in_both_formats() {
        let report = Report::single(
            "records",
            table(&["Class", "Snatch"], &[&["N/A", "126"], &["—", "190"]]),
        );
        assert_eq!(
            report.to_json(),
            json!([{ "class": null, "snatch": 126 }, { "class": null, "snatch": 190 }])
        );
        assert_eq!(report.to_csv(), "class,snatch\n,126\n,190\n");
    }

    #[test]
    fn placeholders_become_null_and_yes_no_booleans() {
        assert_eq!(value("—"), Value::Null);
        assert_eq!(value("?"), Value::Null);
        assert_eq!(value("-"), Value::Null);
        assert_eq!(value("true"), json!(true));
        assert_eq!(value("Yes"), json!(true));
        assert_eq!(value("false"), json!(false));
        assert_eq!(value("No"), json!(false));
        assert_eq!(value("Not set"), json!("Not set"));
    }

    #[test]
    fn optional_tables_are_always_exported_but_shown_only_with_rows() {
        let report = Report::new()
            .headed("summary", "SUMMARY", table(&["Athletes"], &[&["3"]]))
            .headed_if_any("medals", "MEDALS", table(&["Athlete", "Place"], &[]));
        assert_eq!(
            report.to_json(),
            json!({ "summary": [{ "athletes": 3 }], "medals": [] })
        );
        assert_eq!(
            report.to_csv(),
            "# summary\nathletes\n3\n\n# medals\nathlete,place\n"
        );
        assert!(!report.to_text().contains("MEDALS"));
    }

    #[test]
    fn tables_wrap_to_the_width_they_are_given() {
        let long = "A meet name long enough to need wrapping in a narrow terminal";
        let mut report = Report::single("meets", table(&["Meet", "Dates"], &[&[long, "Jun 1"]]));
        report.sections[0].table.set_width(40);
        let text = report.to_text();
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
        let report = Report::single("meets", table(&["Meet"], &[&["A"]]));
        let error = write(&mut Closed, &report, Format::Csv).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
    }

    #[test]
    fn text_keeps_titles_headings_and_the_empty_message() {
        let report = Report::new()
            .titled("TITLE")
            .headed("a", "HEADING", table(&["X"], &[&["1"]]));
        let text = report.to_text();
        assert!(text.starts_with("TITLE\nHEADING\n"));
        let empty = Report::single("meets", table(&["Meet"], &[])).when_empty("No meets.");
        assert_eq!(empty.to_text(), "No meets.");
        assert_eq!(empty.to_json(), json!([]));
    }
}

#[cfg(test)]
mod properties {
    use super::*;
    use crate::fuzz_config::fuzz_config;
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
            let mut table = Table::new();
            table.set_header(vec!["Name", "Note"]);
            for row in &rows {
                table.add_row(row.clone());
            }
            let csv = Report::single("rows", table).to_csv();
            let read = read_csv(&csv);
            prop_assert_eq!(read.len(), rows.len() + 1, "{:?}", csv);
            for (written, read) in rows.iter().zip(read.iter().skip(1)) {
                prop_assert_eq!(read.len(), 2, "{:?}", csv);
                for (index, cell) in written.iter().enumerate() {
                    let header = if index == 0 { "name" } else { "note" };
                    prop_assert_eq!(&read[index], &csv_value(header, cell).replace("\r\n", " ").replace(['\r', '\n'], " "));
                }
            }
        }

        #[test]
        fn a_json_key_is_snake_case_and_keys_itself(header in ".{0,24}") {
            let made = key(&header);
            prop_assert_eq!(key(&made), made.clone());
            prop_assert!(!made.starts_with('_') && !made.ends_with('_') && !made.contains("__"));
            prop_assert!(made.chars().all(|character| character == '_' || character.is_alphanumeric()), "{}", made);
        }

        #[test]
        fn an_exported_cell_is_null_a_flag_a_number_or_its_trimmed_text(cell in ".{0,16}") {
            match value(&cell) {
                Value::Null | Value::Bool(_) => {}
                Value::Number(number) => prop_assert!(number.as_f64().is_some_and(f64::is_finite)),
                Value::String(text) => prop_assert_eq!(text, cell.trim()),
                other @ (Value::Array(_) | Value::Object(_)) => {
                    return Err(TestCaseError::fail(format!("{other}")));
                }
            }
        }

        #[test]
        fn a_whole_number_cell_exports_as_that_integer(number in -9_000_000_000_000_000_i64..9_000_000_000_000_000) {
            prop_assert_eq!(value(&number.to_string()), Value::from(number));
            prop_assert_eq!(value(&format!("{number}kg")), Value::from(number));
        }
    }
}
