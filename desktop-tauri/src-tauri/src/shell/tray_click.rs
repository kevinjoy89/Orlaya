//! Tray click gesture arbitration.
//!
//! A single left-button release has to act immediately: waiting for a possible
//! second click would delay every panel toggle by the double-click window.
//! The arbiter therefore commits the single click at once and, when a second
//! click (or the native Windows double-click event) follows inside the
//! window, reports one `DoubleClick` so the caller can undo that first action.
//! Every physical burst produces one `SingleClick` and at most one
//! `DoubleClick`, never a duplicate action for the same gesture.

use std::time::{Duration, Instant};

/// How long a first left-button release is still considered the first half of
/// a possible double click.
pub const DOUBLE_CLICK_WINDOW: Duration = Duration::from_millis(500);

/// One resolved tray gesture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayClickGesture {
    SingleClick,
    DoubleClick,
}

/// What the caller must do after feeding an event into [`TrayClickArbiter`].
#[derive(Debug, Default, PartialEq, Eq)]
pub struct TrayClickOutcome {
    /// Gestures to act on now (zero, one, or a single followed by a double).
    pub gestures: Vec<TrayClickGesture>,
}

/// Arbitrates raw left-button events into single-click and double-click gestures.
#[derive(Debug)]
pub struct TrayClickArbiter {
    window: Duration,
    /// Time of the most recent single click that has not yet been upgraded to
    /// a double click.
    last_single_at: Option<Instant>,
    /// End of the quiet period after a resolved double-click burst.
    suppress_until: Option<Instant>,
}

impl Default for TrayClickArbiter {
    fn default() -> Self {
        Self::new(DOUBLE_CLICK_WINDOW)
    }
}

impl TrayClickArbiter {
    pub fn new(window: Duration) -> Self {
        Self {
            window,
            last_single_at: None,
            suppress_until: None,
        }
    }

    /// Feed one left-button release and resolve it immediately.
    pub fn on_left_up(&mut self, now: Instant) -> TrayClickOutcome {
        let mut out = TrayClickOutcome::default();

        if let Some(until) = self.suppress_until {
            if now < until {
                // Still inside an already-handled burst: swallow the click
                // and extend the quiet period so the whole burst stays one
                // gesture.
                self.suppress_until = Some(now + self.window);
                return out;
            }
            self.suppress_until = None;
        }

        if let Some(last) = self.last_single_at {
            if now.saturating_duration_since(last) <= self.window {
                // The first click already acted as a single click; the caller
                // receives the double-click signal to undo it and open the
                // main window instead.
                self.last_single_at = None;
                self.suppress_until = Some(now + self.window);
                out.gestures.push(TrayClickGesture::DoubleClick);
                return out;
            }
            self.last_single_at = None;
        }

        self.last_single_at = Some(now);
        out.gestures.push(TrayClickGesture::SingleClick);
        out
    }

    /// Feed the native Windows double-click event. It usually follows two
    /// `LeftUp` events that already resolved the gesture, so it must stay
    /// silent inside that burst.
    pub fn on_native_double_click(&mut self, now: Instant) -> TrayClickOutcome {
        let mut out = TrayClickOutcome::default();
        if let Some(until) = self.suppress_until {
            if now < until {
                self.suppress_until = Some(now + self.window);
                return out;
            }
            self.suppress_until = None;
        }
        self.last_single_at = None;
        self.suppress_until = Some(now + self.window);
        out.gestures.push(TrayClickGesture::DoubleClick);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: Duration = Duration::from_millis(500);

    fn ms(t0: Instant, delta: u64) -> Instant {
        t0 + Duration::from_millis(delta)
    }

    #[test]
    fn first_left_up_commits_a_single_click_immediately() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();

        let out = arbiter.on_left_up(t0);
        assert_eq!(
            out.gestures,
            vec![TrayClickGesture::SingleClick],
            "a single click has to act right away so the panel is visible within the latency budget"
        );
    }

    #[test]
    fn second_left_up_inside_the_window_upgrades_to_one_double_click() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();

        assert_eq!(
            arbiter.on_left_up(t0).gestures,
            vec![TrayClickGesture::SingleClick]
        );
        let second = arbiter.on_left_up(ms(t0, 120));
        assert_eq!(second.gestures, vec![TrayClickGesture::DoubleClick]);
        assert!(
            arbiter.on_left_up(ms(t0, 200)).gestures.is_empty(),
            "clicks in the same burst are swallowed after the double click resolved"
        );
    }

    #[test]
    fn native_double_click_after_one_left_up_is_one_double_click() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();

        assert_eq!(
            arbiter.on_left_up(t0).gestures,
            vec![TrayClickGesture::SingleClick]
        );
        let double = arbiter.on_native_double_click(ms(t0, 120));
        assert_eq!(double.gestures, vec![TrayClickGesture::DoubleClick]);

        let trailing = arbiter.on_left_up(ms(t0, 130));
        assert!(
            trailing.gestures.is_empty(),
            "the trailing up belongs to the double click"
        );
    }

    #[test]
    fn native_double_click_after_both_ups_does_not_fire_twice() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        arbiter.on_left_up(t0);
        assert_eq!(
            arbiter.on_left_up(ms(t0, 80)).gestures,
            vec![TrayClickGesture::DoubleClick]
        );
        assert!(
            arbiter.on_native_double_click(ms(t0, 90)).gestures.is_empty(),
            "Windows reports the double click natively after the two clicks"
        );
    }

    #[test]
    fn rapid_click_burst_executes_one_single_and_one_double_click() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let mut gestures = Vec::new();
        for i in 0..5u64 {
            gestures.extend(arbiter.on_left_up(ms(t0, i * 70)).gestures);
        }

        assert_eq!(
            gestures,
            vec![TrayClickGesture::SingleClick, TrayClickGesture::DoubleClick]
        );
        assert!(arbiter.on_left_up(ms(t0, 400)).gestures.is_empty());
    }

    #[test]
    fn clicks_after_the_window_resolve_as_new_single_clicks() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        assert_eq!(
            arbiter.on_left_up(t0).gestures,
            vec![TrayClickGesture::SingleClick]
        );
        assert_eq!(
            arbiter.on_left_up(ms(t0, 800)).gestures,
            vec![TrayClickGesture::SingleClick]
        );
    }

    #[test]
    fn a_burst_is_swallowed_until_the_window_after_the_last_click() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        arbiter.on_left_up(t0);
        assert_eq!(
            arbiter.on_left_up(ms(t0, 100)).gestures,
            vec![TrayClickGesture::DoubleClick]
        );
        assert!(arbiter.on_left_up(ms(t0, 400)).gestures.is_empty());

        let next = arbiter.on_left_up(ms(t0, 901));
        assert_eq!(
            next.gestures,
            vec![TrayClickGesture::SingleClick],
            "a quiet gap starts a new gesture"
        );
    }

    #[test]
    fn a_double_click_without_a_prior_up_still_resolves() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        assert_eq!(
            arbiter.on_native_double_click(t0).gestures,
            vec![TrayClickGesture::DoubleClick]
        );
    }
}
