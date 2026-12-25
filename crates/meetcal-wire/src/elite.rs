use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    PercentA,
    Qpoints,
    Qmasters,
    Sinclair,
}

impl Method {
    pub const ALL: [Self; 4] = [
        Self::PercentA,
        Self::Qpoints,
        Self::Qmasters,
        Self::Sinclair,
    ];

    pub fn value(self) -> &'static str {
        match self {
            Self::PercentA => "percentA",
            Self::Qpoints => "qpoints",
            Self::Qmasters => "qmasters",
            Self::Sinclair => "sinclair",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|method| method.value() == value)
    }

    fn label(self) -> &'static str {
        match self {
            Self::PercentA => "% of A Standard",
            Self::Qpoints => "Q-points",
            Self::Qmasters => "Q-masters",
            Self::Sinclair => "Sinclair",
        }
    }

    pub fn score(self, value: f64) -> String {
        match self {
            Self::PercentA => format!("{value:.1}%"),
            Self::Qpoints | Self::Qmasters | Self::Sinclair => format!("{value:.2}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EliteList {
    Overall,
    Youth,
    Junior,
    Senior,
    Masters,
}

impl EliteList {
    pub const ALL: [Self; 5] = [
        Self::Overall,
        Self::Youth,
        Self::Junior,
        Self::Senior,
        Self::Masters,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Self::Overall => "overall",
            Self::Youth => "youth",
            Self::Junior => "junior",
            Self::Senior => "senior",
            Self::Masters => "masters",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Overall => "Overall",
            Self::Youth => "Youth",
            Self::Junior => "Junior",
            Self::Senior => "Senior",
            Self::Masters => "Masters",
        }
    }

    pub fn default_method(self) -> Method {
        match self {
            Self::Overall | Self::Youth | Self::Junior | Self::Senior => Method::PercentA,
            Self::Masters => Method::Qmasters,
        }
    }

    pub fn methods(self) -> &'static [Method] {
        match self {
            Self::Overall => &[Method::PercentA, Method::Sinclair, Method::Qpoints],
            Self::Youth => &[Method::PercentA, Method::Sinclair],
            Self::Junior | Self::Senior => &[Method::PercentA, Method::Qpoints, Method::Sinclair],
            Self::Masters => &[Method::Qmasters, Method::PercentA, Method::Sinclair],
        }
    }

    pub fn method_label(self, method: Method) -> &'static str {
        match (self, method) {
            (Self::Overall, Method::Qpoints) => "Q-points (Masters: Q-masters)",
            (Self::Masters, Method::PercentA) => "% of Senior A Standard",
            _ => method.label(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ByList<T> {
    pub overall: T,
    pub youth: T,
    pub junior: T,
    pub senior: T,
    pub masters: T,
}

impl<T> ByList<T> {
    pub fn each(value: impl Fn(EliteList) -> T) -> Self {
        Self {
            overall: value(EliteList::Overall),
            youth: value(EliteList::Youth),
            junior: value(EliteList::Junior),
            senior: value(EliteList::Senior),
            masters: value(EliteList::Masters),
        }
    }

    pub fn of(&self, list: EliteList) -> &T {
        match list {
            EliteList::Overall => &self.overall,
            EliteList::Youth => &self.youth,
            EliteList::Junior => &self.junior,
            EliteList::Senior => &self.senior,
            EliteList::Masters => &self.masters,
        }
    }

    pub fn set(&mut self, list: EliteList, value: T) {
        match list {
            EliteList::Overall => self.overall = value,
            EliteList::Youth => self.youth = value,
            EliteList::Junior => self.junior = value,
            EliteList::Senior => self.senior = value,
            EliteList::Masters => self.masters = value,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::project_file;

    #[test]
    fn each_lists_methods_default_first_are_the_servers() {
        let server = project_file("convex/lib/elite.ts");
        let choices = server
            .split_once("export const ELITE_METHOD_CHOICES")
            .and_then(|(_, rest)| rest.split_once("};"))
            .map(|(choices, _)| choices)
            .expect("convex/lib/elite.ts declares ELITE_METHOD_CHOICES");
        let server_lists: Vec<&str> = choices
            .lines()
            .filter(|line| line.contains(": ['"))
            .collect();
        assert_eq!(server_lists.len(), EliteList::ALL.len());
        for list in EliteList::ALL {
            let line = server_lists
                .iter()
                .find(|line| line.trim_start().starts_with(&format!("{}:", list.key())))
                .unwrap_or_else(|| panic!("the server has no {} list", list.key()));
            let server_methods: Vec<&str> = line.split('\'').skip(1).step_by(2).collect();
            let methods: Vec<&str> = list.methods().iter().map(|method| method.value()).collect();
            assert_eq!(methods, server_methods, "{}", list.key());
            assert_eq!(list.methods().first(), Some(&list.default_method()));
        }
    }

    #[test]
    fn a_method_reads_back_from_its_value() {
        for method in Method::ALL {
            assert_eq!(Method::parse(method.value()), Some(method));
        }
        assert_eq!(Method::parse("nope"), None);
    }

    #[test]
    fn a_method_says_which_standard_or_points_a_list_uses() {
        assert_eq!(
            EliteList::Senior.method_label(Method::PercentA),
            "% of A Standard"
        );
        assert_eq!(
            EliteList::Masters.method_label(Method::PercentA),
            "% of Senior A Standard"
        );
        assert_eq!(
            EliteList::Overall.method_label(Method::Qpoints),
            "Q-points (Masters: Q-masters)"
        );
        assert_eq!(EliteList::Junior.method_label(Method::Qpoints), "Q-points");
        assert_eq!(
            EliteList::Masters.method_label(Method::Qmasters),
            "Q-masters"
        );
    }

    #[test]
    fn a_score_shows_its_methods_unit() {
        assert_eq!(Method::PercentA.score(98.345), "98.3%");
        assert_eq!(Method::Sinclair.score(251.236), "251.24");
        assert_eq!(Method::Qmasters.score(300.0), "300.00");
    }

    #[test]
    fn each_list_keeps_its_own_value() {
        let mut by_list = ByList::each(EliteList::key);
        for list in EliteList::ALL {
            assert_eq!(*by_list.of(list), list.key());
        }
        by_list.set(EliteList::Senior, "changed");
        let changed: Vec<_> = EliteList::ALL
            .into_iter()
            .filter(|list| *by_list.of(*list) != list.key())
            .collect();
        assert_eq!(changed, [EliteList::Senior]);
    }
}
