//! In-memory quick panel window state: pin, dragged position, anchor and the
//! last content-driven height. Nothing here is written to disk; a new launch
//! always starts docked, unpinned and at the default height.

use serde::Serialize;

use super::quick_panel_placement::Point;

/// Largest content height accepted from the page, in logical pixels. The
/// geometry planner still clamps the real window to the monitor work area.
pub const MAX_REPORTED_CONTENT_HEIGHT: f64 = 4096.0;

/// Payload returned by the pin commands and consumed by the panel control.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct QuickPanelPinState {
    pub pinned: bool,
}

/// Where the next layout pass should put the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlacementIntent {
    /// Dock beside the menu bar or taskbar icon on its monitor.
    Docked,
    /// Keep the pinned window where the user dragged it.
    Detached(i32, i32),
}

/// Pure session state of the quick panel window.
#[derive(Debug, Clone, PartialEq)]
pub struct QuickPanelMemory {
    pinned: bool,
    desired_height: f64,
    anchor: Option<Point>,
    dragged: Option<(i32, i32)>,
    last_placed: Option<(i32, i32)>,
}

impl QuickPanelMemory {
    /// Start a run unpinned, docked, with the supplied fallback height.
    pub fn new(default_height: f64) -> Self {
        Self {
            pinned: false,
            desired_height: default_height.clamp(0.0, MAX_REPORTED_CONTENT_HEIGHT),
            anchor: None,
            dragged: None,
            last_placed: None,
        }
    }

    /// Whether the panel is currently pinned.
    pub fn pinned(&self) -> bool {
        self.pinned
    }

    /// Last content height reported by the page, in logical pixels.
    pub fn desired_height(&self) -> f64 {
        self.desired_height
    }

    /// Last known tray icon centre in global physical pixels.
    pub fn anchor(&self) -> Option<Point> {
        self.anchor
    }

    /// Session-only dragged position of a pinned window.
    pub fn dragged_position(&self) -> Option<(i32, i32)> {
        self.dragged
    }

    /// How the window should be arranged right now.
    pub fn intent(&self) -> PlacementIntent {
        if self.pinned {
            if let Some((x, y)) = self.dragged {
                return PlacementIntent::Detached(x, y);
            }
        }
        PlacementIntent::Docked
    }

    /// Change the pin flag; unpinning forgets the dragged position so the next
    /// layout docks the panel back beside the icon.
    pub fn set_pinned(&mut self, pinned: bool) -> bool {
        let changed = self.pinned != pinned;
        self.pinned = pinned;
        if !pinned {
            self.dragged = None;
        }
        changed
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

    /// Record a programmatic placement; a detached window keeps its clamped
    /// position as the new dragged position.
    pub fn note_placement(&mut self, x: i32, y: i32) {
        self.last_placed = Some((x, y));
        if self.pinned && self.dragged.is_some() {
            self.dragged = Some((x, y));
        }
    }

    /// Record a user move; returns whether it changed the dragged position.
    pub fn note_window_moved(&mut self, x: i32, y: i32) -> bool {
        if !self.pinned {
            return false;
        }
        if self.last_placed == Some((x, y)) {
            return false;
        }
        self.dragged = Some((x, y));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> QuickPanelMemory {
        QuickPanelMemory::new(620.0)
    }

    #[test]
    fn a_new_launch_starts_unpinned_docked_and_at_the_default_height() {
        let m = memory();
        assert!(!m.pinned());
        assert_eq!(m.intent(), PlacementIntent::Docked);
        assert_eq!(m.desired_height(), 620.0);
        assert_eq!(m.dragged_position(), None);
        assert_eq!(m.anchor(), None);
    }

    #[test]
    fn pinned_window_keeps_its_dragged_position_but_unpinning_releases_it() {
        let mut m = memory();
        assert!(!m.note_window_moved(500, 300), "unpinned windows do not drag");
        assert!(m.set_pinned(true));
        assert_eq!(m.intent(), PlacementIntent::Docked);
        assert!(m.note_window_moved(500, 300));
        assert_eq!(m.dragged_position(), Some((500, 300)));
        assert_eq!(m.intent(), PlacementIntent::Detached(500, 300));

        assert!(m.set_pinned(false));
        assert_eq!(m.dragged_position(), None);
        assert_eq!(m.intent(), PlacementIntent::Docked);

        assert!(m.set_pinned(true));
        assert_eq!(m.intent(), PlacementIntent::Docked);
        assert_eq!(m.dragged_position(), None, "cleared drag is not restored");
    }

    #[test]
    fn programmatic_placements_are_not_mistaken_for_user_drags() {
        let mut m = memory();
        m.note_placement(100, 100);
        assert!(!m.note_window_moved(100, 100));
        assert_eq!(m.dragged_position(), None);

        m.set_pinned(true);
        m.note_placement(100, 100);
        assert!(!m.note_window_moved(100, 100));
        assert_eq!(m.intent(), PlacementIntent::Docked);

        assert!(m.note_window_moved(220, 180));
        assert_eq!(m.intent(), PlacementIntent::Detached(220, 180));
        m.note_placement(220, 180);
        assert_eq!(m.dragged_position(), Some((220, 180)));
        m.note_placement(240, 200);
        assert_eq!(m.dragged_position(), Some((240, 200)));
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
