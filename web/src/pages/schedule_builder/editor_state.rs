use super::models::{MAX_BUILDER_EDITS, Start};
use crate::utils::api::{Basis, BuilderEdit, BuilderOptions, ScheduleBase, Work};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct EditorState {
    starting_basis: Basis,
    work: Option<Work>,
    replaced: Option<Work>,
}

impl EditorState {
    pub(crate) fn opened(start: Start) -> Self {
        Self {
            starting_basis: start.work.basis.clone(),
            work: start.built.then_some(start.work),
            replaced: None,
        }
    }

    pub(crate) fn work(&self) -> Option<&Work> {
        self.work.as_ref()
    }

    pub(crate) fn is_rebuilding(&self) -> bool {
        self.replaced.is_some()
    }

    pub(crate) fn apply(&mut self, options: BuilderOptions) {
        let previous = self.work.take();
        let basis = previous
            .as_ref()
            .map_or(&self.starting_basis, |work| &work.basis);
        self.work = Some(Work {
            options,
            edits: Vec::new(),
            basis: Basis {
                base: ScheduleBase::Entries,
                base_version: basis.base_version.clone(),
            },
        });
        if self.replaced.is_none() {
            self.replaced = previous;
        }
    }

    pub(crate) fn built(&mut self) {
        self.replaced = None;
    }

    pub(crate) fn restore(&mut self) -> Option<usize> {
        let kept = self.replaced.take()?;
        let edits = kept.edits.len();
        self.work = Some(kept);
        Some(edits)
    }

    pub(crate) fn add_edit(&mut self, edit: BuilderEdit) -> Result<(), String> {
        let Some(work) = &mut self.work else {
            return Ok(());
        };
        if work.edits.len() >= MAX_BUILDER_EDITS {
            return Err(format!(
                "A schedule holds at most {MAX_BUILDER_EDITS} edits. Build again to start over."
            ));
        }
        work.edits.push(edit);
        Ok(())
    }

    pub(crate) fn undo(&mut self) {
        if let Some(work) = &mut self.work {
            work.edits.pop();
        }
    }

    pub(crate) fn replace(&mut self, work: Work) {
        self.work = Some(work);
    }
}

#[cfg(test)]
mod tests {
    use super::super::models::Baseline;
    use super::*;
    use crate::utils::api::{Grouping, SessionOrder};

    fn options(session_minutes: u32) -> BuilderOptions {
        BuilderOptions {
            days: Vec::new(),
            session_minutes,
            break_minutes: 0,
            max_athletes_per_platform: 15,
            max_sessions_per_day: None,
            platforms: vec!["Red".to_owned()],
            grouping: Grouping::WeightClass,
            separate_age_groups: true,
            order: SessionOrder::WomenThenMen,
        }
    }

    fn swap(session: u32) -> BuilderEdit {
        BuilderEdit::SwapSessions {
            session,
            with_session: session + 1,
        }
    }

    fn opened(built: bool, basis: Basis) -> EditorState {
        EditorState::opened(Start {
            work: Work {
                options: options(120),
                edits: Vec::new(),
                basis,
            },
            built,
            notice: None,
            baseline: Baseline::default(),
            set_aside: None,
        })
    }

    fn published(version: &str) -> Basis {
        Basis {
            base: ScheduleBase::Published,
            base_version: Some(version.to_owned()),
        }
    }

    #[test]
    fn a_first_build_keeps_the_entries_version_the_meet_opened_with() {
        let entries = Basis {
            base: ScheduleBase::Entries,
            base_version: Some("p3".to_owned()),
        };
        let mut state = opened(false, entries.clone());
        assert_eq!(state.work(), None);
        state.apply(options(90));
        assert_eq!(
            state.work(),
            Some(&Work {
                options: options(90),
                edits: Vec::new(),
                basis: entries,
            })
        );
        assert!(!state.is_rebuilding());
        assert_eq!(state.restore(), None);
    }

    #[test]
    fn a_rebuild_that_fails_restores_the_work_it_replaced() {
        let mut state = opened(true, published("p2"));
        state.add_edit(swap(1)).unwrap();
        let before = state.work().cloned();
        state.apply(options(90));
        assert!(state.is_rebuilding());
        assert_eq!(
            state.work().map(|work| (work.edits.len(), &work.basis)),
            Some((
                0,
                &Basis {
                    base: ScheduleBase::Entries,
                    base_version: Some("p2".to_owned())
                }
            ))
        );
        state.apply(options(60));
        assert_eq!(state.restore(), Some(1));
        assert_eq!(state.work().cloned(), before);
        assert!(!state.is_rebuilding());
    }

    #[test]
    fn a_rebuild_that_answers_is_kept() {
        let mut state = opened(true, Basis::default());
        state.apply(options(90));
        state.built();
        assert_eq!(state.restore(), None);
        assert_eq!(
            state.work().map(|work| work.options.session_minutes),
            Some(90)
        );
    }

    #[test]
    fn edits_stop_at_the_servers_limit_and_undo_one_at_a_time() {
        let mut state = opened(true, Basis::default());
        for session in 0..MAX_BUILDER_EDITS {
            state.add_edit(swap(session as u32)).unwrap();
        }
        assert!(state.add_edit(swap(1)).is_err());
        state.undo();
        assert_eq!(
            state.work().map(|work| work.edits.len()),
            Some(MAX_BUILDER_EDITS - 1)
        );
    }
}
