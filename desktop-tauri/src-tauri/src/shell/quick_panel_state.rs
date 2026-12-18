//! In-memory quick panel window state: the anchor and the last content-driven
//! height. Nothing here is written to disk; a new launch always starts docked
//! at the default height

use super::quick_panel_placement::Point;

/// Largest content height accepted from the page, in logical pixels. The
/// geometry planner still clamps the real window to the monitor work area.
pub const MAX_REPORTED_CONTENT_HEIGHT: f64 = 4096.0;

/// Pure session state of the quick panel window.
#[derive(Debug, Clone, PartialEq)]
pub struct QuickPanelMemory {
    desired_height: f64,
    anchor: Option<Point>,
}

impl QuickPanelMemory {
    /// Start a run docked, with the supplied fallback height
    pub fn new(default_height: f64) -> Self {
        Self {
            desired_height: default_height.clamp(0.0, MAX_REPORTED_CONTENT_HEIGHT),
            anchor: None,
        }
    }

    /// Last content height reported by the page, in logical pixels.
    pub fn desired_height(&self) -> f64 {
        self.desired_height
    }

    /// Last known tray icon centre in global physical pixels.
    pub fn anchor(&self) -> Option<Point> {
        self.anchor
    }

    /// Record a new content height; returns whether it moved enough to matter.
    pub fn set_desired_height(&mut self, height: f64) -> bool {
        let clamped = if height.is_finite() {
            height.clamp(0.0, MAX_REPORTED_CONTENT_HEIGHT)
        } else {
            0.0
        };
        let changed = (clamped - self.desired_height).abs() >= 0.5;
        if changed {
            self.desired_height = clamped;
        }
        changed
    }

    /// Remember the tray icon rectangle centre used for the next reveal.
    pub fn set_anchor(&mut self, anchor: Point) {
        self.anchor = Some(anchor);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> QuickPanelMemory {
        QuickPanelMemory::new(620.0)
    }

    #[test]
    fn a_new_launch_starts_docked_and_at_the_default_height() {
        let m = memory();
        assert_eq!(m.desired_height(), 620.0);
        assert_eq!(m.anchor(), None);
    }

    #[test]
    fn content_height_is_clamped_and_only_changes_when_it_moves_meaningfully() {
        let mut m = memory();
        assert!(!m.set_desired_height(620.2));
        assert!(m.set_desired_height(360.0));
        assert_eq!(m.desired_height(), 360.0);
        assert!(m.set_desired_height(9000.0));
        assert_eq!(m.desired_height(), MAX_REPORTED_CONTENT_HEIGHT);
        assert!(m.set_desired_height(-20.0));
        assert_eq!(m.desired_height(), 0.0);
    }

    #[test]
    fn anchor_is_remembered_for_redocking() {
        let mut m = memory();
        m.set_anchor(Point { x: 1500.0, y: 20.0 });
        assert_eq!(m.anchor(), Some(Point { x: 1500.0, y: 20.0 }));
    }
}
