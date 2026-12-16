//! Tray click gesture arbitration.
//!
//! A raw tray click stream cannot be acted on one event at a time: the first
//! left-button release may still turn out to be the first half of a double
//! click, and Windows reports a double click a second time as a native
//! `DoubleClick` event. This state machine turns the stream into at most one
//! resolved gesture per physical action.

use std::time::{Duration, Instant};

/// How long a left-button release waits for a possible second click before it
/// is committed as a single click.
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
    /// Gestures to act on now (normally zero or one).
    pub gestures: Vec<TrayClickGesture>,
    /// When set, a single-click deadline was armed for this token: call
    /// [`TrayClickArbiter::on_timeout`] with the token after the window.
    pub arm_token: Option<u64>,
}

/// Arbitrates raw left-button events into single-click and double-click gestures.
#[derive(Debug)]
pub struct TrayClickArbiter {
    window: Duration,
    pending_single: Option<PendingSingle>,
    suppress_until: Option<Instant>,
    next_token: u64,
}

#[derive(Debug, Clone, Copy)]
struct PendingSingle {
    token: u64,
    deadline: Instant,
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
            pending_single: None,
            suppress_until: None,
            next_token: 0,
        }
    }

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

        if let Some(pending) = self.pending_single {
            if now < pending.deadline {
                self.pending_single = None;
                self.suppress_until = Some(now + self.window);
                out.gestures.push(TrayClickGesture::DoubleClick);
                return out;
            }
            // The timer ran late: settle the earlier click first, then treat
            // this release as the start of a new sequence below.
            self.pending_single = None;
            out.gestures.push(TrayClickGesture::SingleClick);
        }

        self.next_token = self.next_token.wrapping_add(1);
        let token = self.next_token;
        self.pending_single = Some(PendingSingle {
            token,
            deadline: now + self.window,
        });
        out.arm_token = Some(token);
        out
    }

    pub fn on_native_double_click(&mut self, now: Instant) -> TrayClickOutcome {
        let mut out = TrayClickOutcome::default();
        if let Some(until) = self.suppress_until {
            if now < until {
                self.suppress_until = Some(now + self.window);
                return out;
            }
            self.suppress_until = None;
        }
        self.pending_single = None;
        self.suppress_until = Some(now + self.window);
        out.gestures.push(TrayClickGesture::DoubleClick);
        out
    }

    pub fn on_timeout(&mut self, token: u64, now: Instant) -> Option<TrayClickGesture> {
        let pending = self.pending_single?;
        if pending.token != token || now < pending.deadline {
            return None;
        }
        self.pending_single = None;
        Some(TrayClickGesture::SingleClick)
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
    fn single_left_up_resolves_to_one_single_click_after_the_window() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();

        let out = arbiter.on_left_up(t0);
        assert!(
            out.gestures.is_empty(),
            "a first left-up is not committed yet"
        );
        let token = out
            .arm_token
            .expect("first left-up arms the single-click timer");
        assert_eq!(arbiter.on_timeout(token, ms(t0, 499)), None);
        assert_eq!(
            arbiter.on_timeout(token, ms(t0, 500)),
            Some(TrayClickGesture::SingleClick)
        );
    }

    #[test]
    fn second_left_up_inside_the_window_is_one_double_click() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let first = arbiter.on_left_up(t0);
        let token = first.arm_token.expect("first left-up arms a timer");

        let second = arbiter.on_left_up(ms(t0, 120));
        assert_eq!(second.gestures, vec![TrayClickGesture::DoubleClick]);
        assert_eq!(second.arm_token, None);

        // The cancelled timer must not fire a single click as well.
        assert_eq!(arbiter.on_timeout(token, ms(t0, 500)), None);
    }

    #[test]
    fn native_double_click_cancels_the_pending_single_and_swallows_the_trailing_up() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let first = arbiter.on_left_up(t0);
        let token = first.arm_token.expect("first left-up arms a timer");

        let double = arbiter.on_native_double_click(ms(t0, 120));
        assert_eq!(double.gestures, vec![TrayClickGesture::DoubleClick]);

        let trailing = arbiter.on_left_up(ms(t0, 130));
        assert!(
            trailing.gestures.is_empty(),
            "the trailing up belongs to the double click"
        );
        assert_eq!(arbiter.on_timeout(token, ms(t0, 500)), None);
    }

    #[test]
    fn rapid_click_burst_executes_one_double_click_only() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let mut gestures = Vec::new();
        for i in 0..5u64 {
            gestures.extend(arbiter.on_left_up(ms(t0, i * 70)).gestures);
        }

        assert_eq!(gestures, vec![TrayClickGesture::DoubleClick]);
        assert!(arbiter.on_left_up(ms(t0, 400)).gestures.is_empty());
    }

    #[test]
    fn clicks_after_the_window_resolve_as_new_single_clicks() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let first = arbiter.on_left_up(t0);
        let token = first.arm_token.expect("arms a timer");
        assert_eq!(
            arbiter.on_timeout(token, ms(t0, 500)),
            Some(TrayClickGesture::SingleClick)
        );

        let next = arbiter.on_left_up(ms(t0, 800));
        let token = next.arm_token.expect("a later click starts a fresh wait");
        assert_eq!(
            arbiter.on_timeout(token, ms(t0, 1300)),
            Some(TrayClickGesture::SingleClick)
        );
    }

    #[test]
    fn stale_or_premature_timeouts_do_nothing() {
        let mut arbiter = TrayClickArbiter::new(W);
        let t0 = Instant::now();
        let first = arbiter.on_left_up(t0);
        let token = first.arm_token.expect("arms a timer");

        assert_eq!(arbiter.on_timeout(token + 1, ms(t0, 500)), None);
        assert_eq!(arbiter.on_timeout(token, ms(t0, 100)), None);
        assert_eq!(
            arbiter.on_timeout(token, ms(t0, 500)),
            Some(TrayClickGesture::SingleClick)
        );
        assert_eq!(arbiter.on_timeout(token, ms(t0, 600)), None);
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
        assert_eq!(next.gestures.len(), 0, "a quiet gap starts a new gesture");
        assert!(next.arm_token.is_some());
    }
}
