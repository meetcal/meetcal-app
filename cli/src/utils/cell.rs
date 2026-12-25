use serde_json::Value;

use crate::utils::format::{
    NO_VALUE, display_weight_class, number, percent, points, signed_kg, time_24h, us_date, us_time,
};

const LARGEST_WHOLE_NUMBER: f64 = 9e15;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Cell {
    exported: Value,
    shown: String,
}

impl Cell {
    pub(crate) fn missing() -> Self {
        Self {
            exported: Value::Null,
            shown: String::new(),
        }
    }

    pub(crate) fn text(text: impl Into<String>) -> Self {
        let shown = text.into();
        let exported = match shown.trim() {
            "" => Value::Null,
            text => text.into(),
        };
        Self { exported, shown }
    }

    pub(crate) fn text_or_na(text: Option<&str>) -> Self {
        text.map_or_else(|| Self::missing().shown_as("N/A"), Self::text)
    }

    pub(crate) fn number(value: f64) -> Self {
        let exported = if value.fract() == 0.0 && value.abs() < LARGEST_WHOLE_NUMBER {
            Value::from(value as i64)
        } else {
            Value::from(value)
        };
        Self {
            exported,
            shown: number(value),
        }
    }

    pub(crate) fn count(value: usize) -> Self {
        Self {
            exported: value.into(),
            shown: value.to_string(),
        }
    }

    pub(crate) fn flag(value: bool) -> Self {
        Self {
            exported: value.into(),
            shown: value.to_string(),
        }
    }

    pub(crate) fn yes_no(value: bool) -> Self {
        Self::flag(value).shown_as(if value { "Yes" } else { "No" })
    }

    pub(crate) fn date(iso: &str) -> Self {
        Self::text(iso).shown_as(us_date(iso))
    }

    pub(crate) fn time(clock: &str) -> Self {
        Self::text(time_24h(clock)).shown_as(us_time(clock))
    }

    pub(crate) fn year(year: &str) -> Self {
        year.trim()
            .parse()
            .map_or_else(|_| Self::missing(), Self::number)
            .shown_as(year)
    }

    pub(crate) fn kilograms(value: f64) -> Self {
        Self::number(value).shown_as(format!("{}kg", number(value)))
    }

    pub(crate) fn kilograms_changed(change: Option<f64>) -> Self {
        Self::optional(change).shown_as(signed_kg(change))
    }

    pub(crate) fn percent(value: Option<f64>) -> Self {
        Self::optional(value).shown_as(percent(value))
    }

    pub(crate) fn points(value: Option<f64>) -> Self {
        Self::optional(value).shown_as(points(value))
    }

    pub(crate) fn body_weight(kilograms: f64) -> Self {
        Self::if_lifted(kilograms, NO_VALUE)
    }

    pub(crate) fn if_lifted(kilograms: f64, otherwise: &str) -> Self {
        if kilograms.is_finite() && kilograms > 0.0 {
            Self::number(kilograms)
        } else {
            Self::missing().shown_as(otherwise)
        }
    }

    pub(crate) fn weight_class(label: &str) -> Self {
        Self::text(display_weight_class(label))
    }

    pub(crate) fn optional(value: Option<f64>) -> Self {
        value.map_or_else(Self::missing, Self::number)
    }

    pub(crate) fn shown_as(mut self, shown: impl Into<String>) -> Self {
        self.shown = shown.into();
        self
    }

    pub(crate) fn exported(&self) -> &Value {
        &self.exported
    }

    pub(crate) fn shown(&self) -> &str {
        &self.shown
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn both(cell: &Cell) -> (Value, &str) {
        (cell.exported().clone(), cell.shown())
    }

    #[test]
    fn text_is_never_read_as_another_type() {
        for text in [
            "No", "Yes", "true", "-", "—", "?", "N/A", "42", "60kg", "50%",
        ] {
            assert_eq!(both(&Cell::text(text)), (json!(text), text));
        }
        assert_eq!(both(&Cell::text(" Red ")), (json!("Red"), " Red "));
        assert_eq!(both(&Cell::text("  ")).0, Value::Null);
    }

    #[test]
    fn a_number_exports_its_value_and_shows_what_reads_well() {
        assert_eq!(both(&Cell::number(215.0)), (json!(215), "215"));
        assert_eq!(both(&Cell::number(-0.0)), (json!(0), "0"));
        assert_eq!(both(&Cell::kilograms(142.5)), (json!(142.5), "142.5kg"));
        assert_eq!(both(&Cell::count(3)), (json!(3), "3"));
        assert_eq!(
            both(&Cell::points(Some(240.612_093))),
            (json!(240.612_093), "240.61")
        );
        assert_eq!(both(&Cell::percent(Some(83.33))), (json!(83.33), "83.3%"));
        assert_eq!(
            both(&Cell::kilograms_changed(Some(12.0))),
            (json!(12), "+12kg")
        );
        assert_eq!(both(&Cell::number(f64::NAN)).0, Value::Null);
    }

    #[test]
    fn a_value_nobody_has_is_null_however_it_shows() {
        assert_eq!(both(&Cell::points(None)), (Value::Null, ""));
        assert_eq!(both(&Cell::percent(None)), (Value::Null, "N/A"));
        assert_eq!(both(&Cell::kilograms_changed(None)), (Value::Null, "N/A"));
        assert_eq!(both(&Cell::body_weight(0.0)), (Value::Null, "—"));
        assert_eq!(both(&Cell::year("?")), (Value::Null, "?"));
    }

    #[test]
    fn dates_and_times_export_the_form_that_sorts() {
        assert_eq!(
            both(&Cell::date("2026-06-20")),
            (json!("2026-06-20"), "Jun 20, 2026")
        );
        assert_eq!(both(&Cell::time("08:00:00")), (json!("08:00"), "8:00 AM"));
        assert_eq!(both(&Cell::year("2026")), (json!(2026), "2026"));
        assert_eq!(both(&Cell::yes_no(true)), (json!(true), "Yes"));
        assert_eq!(both(&Cell::flag(false)), (json!(false), "false"));
        assert_eq!(both(&Cell::weight_class("+110")).0, json!("110+kg"));
    }
}
