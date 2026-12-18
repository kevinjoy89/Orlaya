//! Pure work-area geometry for the quick panel window.
//!
//! All monitor and window rectangles here are physical pixels in the global
//! desktop coordinate space Tauri reports. The planner converts each monitor
//! into its own logical frame using that monitor's scale factor, so mixed-DPI
//! setups place the card at the right physical size.
//!
//! The window is a transparent frame around the card: every side carries
//! [`PANEL_SHADOW_MARGIN`] logical pixels of empty surface that the page paints
//! the card shadow into. Placement keeps the whole window inside the work area,
//! so the transparent inset never hangs over a menu bar or a taskbar where it
//! could swallow clicks meant for the system.

/// Logical width of the panel card itself.
pub const PANEL_WIDTH: f64 = 420.0;

/// Logical height cap of the panel card.
pub const PANEL_MAX_HEIGHT: f64 = 680.0;

/// Logical floor used when reported content is shorter than a usable panel.
pub const PANEL_MIN_HEIGHT: f64 = 160.0;

/// Logical card height used before the page reports its first measurement.
pub const PANEL_DEFAULT_HEIGHT: f64 = 620.0;

/// Width of the transparent surface around the card, in logical pixels.
///
/// The page draws the card shadow into this inset, so the native window is this
/// much larger than the card on every side. It is also the closest the card can
/// get to a work-area edge: placement clamps the whole window into the work
/// area, never the card, so the transparent surface cannot cover a menu bar or a
/// taskbar that the clamp had to respect.
pub const PANEL_SHADOW_MARGIN: f64 = 24.0;

/// Window width: the card plus the shadow inset on both sides.
pub fn window_width() -> f64 {
    PANEL_WIDTH + 2.0 * PANEL_SHADOW_MARGIN
}

/// Logical window height for one card height: the card plus both insets.
pub fn window_height_for_content(content_height: f64) -> f64 {
    content_height + 2.0 * PANEL_SHADOW_MARGIN
}

/// Window height before the page reports its first content height.
pub fn window_initial_height() -> f64 {
    window_height_for_content(PANEL_DEFAULT_HEIGHT)
}

/// Largest window height: the card cap plus the shadow inset on both sides.
pub fn window_max_height() -> f64 {
    window_height_for_content(PANEL_MAX_HEIGHT)
}

/// A point in global physical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// A rectangle in global physical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    /// Right edge in physical pixels.
    pub fn right(&self) -> f64 {
        self.x + self.width
    }

    /// Bottom edge in physical pixels.
    pub fn bottom(&self) -> f64 {
        self.y + self.height
    }

    /// Whether a physical point lies in this rectangle.
    pub fn contains(&self, point: Point) -> bool {
        point.x >= self.x
            && point.x < self.right()
            && point.y >= self.y
            && point.y < self.bottom()
    }
}

/// Physical bounds and usable work area of one monitor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorArea {
    /// Full monitor bounds in physical pixels.
    pub bounds: Rect,
    /// Work area left after the menu bar, taskbar or dock, in physical pixels.
    pub work_area: Rect,
    /// Physical pixels per logical pixel on this monitor.
    pub scale_factor: f64,
}

/// Physical outer rectangle chosen for the quick panel window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PanelPlacement {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Edge of the monitor that hosts the menu bar or taskbar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarEdge {
    Top,
    Bottom,
    Left,
    Right,
}

fn clamp(value: f64, min: f64, max: f64) -> f64 {
    if max < min {
        min
    } else {
        value.min(max).max(min)
    }
}

fn inset_thickness(outer: f64, inner: f64, scale: f64) -> f64 {
    ((outer - inner) / scale).max(0.0)
}

/// Classify which edge of the monitor holds the icon bar.
pub fn detect_bar_edge(monitor: &MonitorArea, anchor: Option<Point>) -> BarEdge {
    let scale = monitor.scale_factor.max(0.1);
    let work = monitor.work_area;
    let bounds = monitor.bounds;
    let top = inset_thickness(work.y, bounds.y, scale);
    let bottom = inset_thickness(bounds.bottom(), work.bottom(), scale);
    let left = inset_thickness(work.x, bounds.x, scale);
    let right = inset_thickness(bounds.right(), work.right(), scale);
    let has_inset = |amount: f64| amount > 0.5 / scale;

    if let Some(anchor) = anchor {
        let mut candidates: Vec<(BarEdge, f64)> = Vec::new();
        if has_inset(top) && anchor.y < work.y {
            candidates.push((BarEdge::Top, work.y - anchor.y));
        }
        if has_inset(bottom) && anchor.y >= work.bottom() {
            candidates.push((BarEdge::Bottom, anchor.y - work.bottom()));
        }
        if has_inset(left) && anchor.x < work.x {
            candidates.push((BarEdge::Left, work.x - anchor.x));
        }
        if has_inset(right) && anchor.x >= work.right() {
            candidates.push((BarEdge::Right, anchor.x - work.right()));
        }
        if let Some((edge, _)) = candidates.into_iter().min_by(|a, b| {
            a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal)
        }) {
            return edge;
        }
    }

    if has_inset(top) {
        return BarEdge::Top;
    }
    if has_inset(bottom) {
        return BarEdge::Bottom;
    }
    if has_inset(left) {
        return BarEdge::Left;
    }
    if has_inset(right) {
        return BarEdge::Right;
    }

    // A borderless or auto-hidden bar leaves no inset to read. Use the nearest
    // monitor edge to the anchor, defaulting to the top when nothing is known.
    match anchor {
        Some(anchor) => {
            let distances = [
                (BarEdge::Top, (anchor.y - bounds.y).abs()),
                (BarEdge::Bottom, (bounds.bottom() - anchor.y).abs()),
                (BarEdge::Left, (anchor.x - bounds.x).abs()),
                (BarEdge::Right, (bounds.right() - anchor.x).abs()),
            ];
            distances
                .into_iter()
                .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(edge, _)| edge)
                .unwrap_or(BarEdge::Top)
        }
        None => BarEdge::Top,
    }
}

fn distance_sq_to_rect(point: Point, rect: &Rect) -> f64 {
    let dx = if point.x < rect.x {
        rect.x - point.x
    } else if point.x > rect.right() {
        point.x - rect.right()
    } else {
        0.0
    };
    let dy = if point.y < rect.y {
        rect.y - point.y
    } else if point.y > rect.bottom() {
        point.y - rect.bottom()
    } else {
        0.0
    };
    dx * dx + dy * dy
}

fn intersection_area(a: &Rect, b: &Rect) -> f64 {
    let width = (a.right().min(b.right()) - a.x.max(b.x)).max(0.0);
    let height = (a.bottom().min(b.bottom()) - a.y.max(b.y)).max(0.0);
    width * height
}

/// Pick the monitor index for an anchor point, falling back to the nearest
/// monitor and finally the first (primary) entry.
pub fn monitor_for_point(monitors: &[MonitorArea], anchor: Option<Point>) -> usize {
    if monitors.is_empty() {
        return 0;
    }
    let Some(anchor) = anchor else {
        return 0;
    };
    if let Some(index) = monitors.iter().position(|m| m.bounds.contains(anchor)) {
        return index;
    }
    monitors
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            distance_sq_to_rect(anchor, &a.bounds)
                .partial_cmp(&distance_sq_to_rect(anchor, &b.bounds))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(index, _)| index)
        .unwrap_or(0)
}

/// Work-area origin and size in the monitor's own logical frame.
fn work_frame(monitor: &MonitorArea) -> (f64, f64, f64, f64) {
    let scale = monitor.scale_factor.max(0.1);
    let bounds = monitor.bounds;
    let work = monitor.work_area;
    (
        (work.x - bounds.x) / scale,
        (work.y - bounds.y) / scale,
        work.width / scale,
        work.height / scale,
    )
}

/// Card extent for a window extent: the window minus the shadow inset.
pub fn content_extent(window_extent: f64) -> f64 {
    (window_extent - 2.0 * PANEL_SHADOW_MARGIN).max(0.0)
}

/// Largest card height a work area of this logical height allows.
///
/// The window is clamped as a whole into the work area, so the room left for
/// the card is the work-area height minus the two shadow insets, capped at
/// [`PANEL_MAX_HEIGHT`]. The shell selftest reads this same function, which
/// keeps the runtime cap and the asserted cap from drifting apart.
pub fn max_content_height(work_height: f64) -> f64 {
    content_extent(window_max_height().min(work_height.max(1.0))).max(1.0)
}

/// Logical window size for a reported card height inside a work area.
///
/// The card keeps [`PANEL_WIDTH`] unless the work area is narrower; its height
/// is the reported content height clamped to the floor, the [`PANEL_MAX_HEIGHT`]
/// cap and the room left in the work area once the shadow inset is taken out.
fn window_size(work_width: f64, work_height: f64, desired_content_height: f64) -> (f64, f64) {
    let width = window_width().min(work_width.max(1.0)).max(1.0);
    let max_content = max_content_height(work_height);
    let min_content = PANEL_MIN_HEIGHT.min(max_content);
    let desired = if desired_content_height.is_finite() {
        desired_content_height.max(0.0)
    } else {
        min_content
    };
    (width, window_height_for_content(clamp(desired, min_content, max_content)))
}

/// Place a window of the given logical size at the preferred logical origin,
/// keeping the whole window inside the work area.
///
/// The shadow inset is part of the window: clamping the frame instead of the
/// card means a docked panel keeps a matching gap to the bar and the transparent
/// surface never covers a taskbar or a menu bar. This clamp is the only place
/// that decides where the frame may sit, so the card's distance to an edge is
/// always [`PANEL_SHADOW_MARGIN`] once the window touches that edge.
fn place_window(
    monitor: &MonitorArea,
    preferred_x: f64,
    preferred_y: f64,
    width: f64,
    height: f64,
) -> PanelPlacement {
    let (work_x, work_y, work_width, work_height) = work_frame(monitor);
    let x = clamp(preferred_x, work_x, (work_x + work_width - width).max(work_x));
    let y = clamp(preferred_y, work_y, (work_y + work_height - height).max(work_y));
    to_physical(monitor, x, y, width, height)
}

fn to_physical(monitor: &MonitorArea, x: f64, y: f64, width: f64, height: f64) -> PanelPlacement {
    let scale = monitor.scale_factor.max(0.1);
    PanelPlacement {
        x: (monitor.bounds.x + x * scale).round() as i32,
        y: (monitor.bounds.y + y * scale).round() as i32,
        width: (width * scale).round().max(1.0) as u32,
        height: (height * scale).round().max(1.0) as u32,
    }
}

/// Place the panel inside one monitor near the bar edge and icon anchor.
pub fn place_panel(
    monitor: &MonitorArea,
    anchor: Option<Point>,
    desired_content_height: f64,
) -> PanelPlacement {
    let scale = monitor.scale_factor.max(0.1);
    let bounds = monitor.bounds;
    let (work_x, work_y, work_width, work_height) = work_frame(monitor);
    let (width, height) = window_size(work_width, work_height, desired_content_height);
    let content_width = content_extent(width);
    let content_height = content_extent(height);
    // The preferred card origin already sits one inset inside the work area, so
    // the window clamp below is a no-op for a card that fits and only moves the
    // frame when the anchor or a narrow work area pushes it.
    let margin = PANEL_SHADOW_MARGIN;
    let edge = detect_bar_edge(monitor, anchor);
    let anchor_local = anchor.map(|p| Point {
        x: (p.x - bounds.x) / scale,
        y: (p.y - bounds.y) / scale,
    });
    let right_aligned = work_x + work_width - margin - content_width;

    // Preferred card origin; the window origin sits one shadow inset outside it.
    let (card_x, card_y) = match edge {
        BarEdge::Top | BarEdge::Bottom => {
            let x = anchor_local
                .map(|a| a.x - content_width / 2.0)
                .unwrap_or(right_aligned);
            let y = match edge {
                BarEdge::Top => work_y + margin,
                _ => work_y + work_height - margin - content_height,
            };
            (x, y)
        }
        BarEdge::Left | BarEdge::Right => {
            let x = match edge {
                BarEdge::Left => work_x + margin,
                _ => work_x + work_width - margin - content_width,
            };
            let y = anchor_local
                .map(|a| a.y - content_height / 2.0)
                .unwrap_or(work_y + margin);
            (x, y)
        }
    };

    place_window(
        monitor,
        card_x - PANEL_SHADOW_MARGIN,
        card_y - PANEL_SHADOW_MARGIN,
        width,
        height,
    )
}

fn visible_enough(monitor: &MonitorArea, current: &Rect) -> bool {
    let work = monitor.work_area;
    let width = (current.right().min(work.right()) - current.x.max(work.x)).max(0.0);
    let height = (current.bottom().min(work.bottom()) - current.y.max(work.y)).max(0.0);
    let scale = monitor.scale_factor.max(0.1);
    let needed_width = (120.0 * scale).min(current.width.max(1.0));
    let needed_height = (40.0 * scale).min(current.height.max(1.0));
    width >= needed_width && height >= needed_height
}

/// Restore a detached window that no longer sits on any current work area.
pub fn ensure_visible(
    monitors: &[MonitorArea],
    current: PanelPlacement,
    desired_height_logical: f64,
) -> Option<PanelPlacement> {
    if monitors.is_empty() {
        return None;
    }
    let current_rect = Rect {
        x: current.x as f64,
        y: current.y as f64,
        width: current.width as f64,
        height: current.height as f64,
    };
    if monitors
        .iter()
        .any(|monitor| visible_enough(monitor, &current_rect))
    {
        return None;
    }

    let center = Point {
        x: current_rect.x + current_rect.width / 2.0,
        y: current_rect.y + current_rect.height / 2.0,
    };
    let target_index = monitors
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| {
            intersection_area(&current_rect, &a.work_area)
                .partial_cmp(&intersection_area(&current_rect, &b.work_area))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .filter(|(_, monitor)| intersection_area(&current_rect, &monitor.work_area) > 0.0)
        .map(|(index, _)| index)
        .unwrap_or_else(|| monitor_for_point(monitors, Some(center)));
    let monitor = &monitors[target_index];
    let scale = monitor.scale_factor.max(0.1);
    let bounds = monitor.bounds;
    let (_, _, work_width, work_height) = work_frame(monitor);
    let (width, height) = window_size(work_width, work_height, desired_height_logical);
    // The recorded rectangle is a window rectangle, so its origin is already
    // the frame origin the clamp expects.
    Some(place_window(
        monitor,
        (current_rect.x - bounds.x) / scale,
        (current_rect.y - bounds.y) / scale,
        width,
        height,
    ))
}

/// Keep a pinned, dragged window at its chosen position while clamping it into
/// the work area of the monitor under that position (or the nearest monitor
/// when its monitor disappeared).
pub fn place_detached(
    monitors: &[MonitorArea],
    position: (i32, i32),
    desired_height_logical: f64,
) -> Option<PanelPlacement> {
    if monitors.is_empty() {
        return None;
    }
    let anchor = Point {
        x: position.0 as f64,
        y: position.1 as f64,
    };
    let monitor = &monitors[monitor_for_point(monitors, Some(anchor))];
    let scale = monitor.scale_factor.max(0.1);
    let bounds = monitor.bounds;
    let (_, _, work_width, work_height) = work_frame(monitor);
    let (width, height) = window_size(work_width, work_height, desired_height_logical);
    Some(place_window(
        monitor,
        (position.0 as f64 - bounds.x) / scale,
        (position.1 as f64 - bounds.y) / scale,
        width,
        height,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(
        bounds: (f64, f64, f64, f64),
        work: (f64, f64, f64, f64),
        scale: f64,
    ) -> MonitorArea {
        MonitorArea {
            bounds: Rect {
                x: bounds.0,
                y: bounds.1,
                width: bounds.2,
                height: bounds.3,
            },
            work_area: Rect {
                x: work.0,
                y: work.1,
                width: work.2,
                height: work.3,
            },
            scale_factor: scale,
        }
    }

    fn point(x: f64, y: f64) -> Option<Point> {
        Some(Point { x, y })
    }

    fn margin() -> f64 {
        PANEL_SHADOW_MARGIN
    }

    /// Window rectangle expected for one card placement.
    fn window_rect(x: i32, y: i32, scale: f64, content_height: u32) -> PanelPlacement {
        PanelPlacement {
            x,
            y,
            width: (window_width() * scale).round() as u32,
            height: ((content_height as f64 + 2.0 * margin()) * scale).round() as u32,
        }
    }

    /// The card rectangle a window rectangle shows, in the same physical frame.
    fn card_rect(placed: PanelPlacement, scale: f64) -> Rect {
        let inset = margin() * scale;
        Rect {
            x: placed.x as f64 + inset,
            y: placed.y as f64 + inset,
            width: placed.width as f64 - 2.0 * inset,
            height: placed.height as f64 - 2.0 * inset,
        }
    }

    #[test]
    fn top_bar_centers_on_the_icon_and_clamps_to_the_right_margin() {
        let m = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0);
        let left = place_panel(&m, point(1600.0, 20.0), 320.0);
        // 1600 - 420 / 2 = 1390 card x, minus the shadow inset for the window
        // origin; the work area starts at y 40 and the window is clamped to it.
        assert_eq!(left, window_rect(1366, 40, 1.0, 320));
        assert_eq!(
            card_rect(left, 1.0),
            Rect { x: 1390.0, y: 64.0, width: 420.0, height: 320.0 }
        );
        let right = place_panel(&m, point(1900.0, 20.0), 320.0);
        assert_eq!(right.x, 1452, "1920 - 468 window width");
        assert_eq!(right.y, 40);
        assert_eq!(
            card_rect(right, 1.0).right(),
            1896.0,
            "the card keeps its inset from the work-area edge"
        );
    }

    #[test]
    fn bottom_taskbar_puts_the_panel_above_it_near_the_tray_icon() {
        let m = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0);
        let placed = place_panel(&m, point(1800.0, 1056.0), 340.0);
        assert_eq!(placed, window_rect(1452, 644, 1.0, 340));
        assert_eq!(
            card_rect(placed, 1.0).bottom(),
            1008.0,
            "the card clears the taskbar by the shadow inset"
        );
    }

    #[test]
    fn side_taskbars_put_the_panel_beside_them_and_clamp_vertically() {
        let left = monitor((0.0, 0.0, 1920.0, 1080.0), (56.0, 0.0, 1864.0, 1080.0), 1.0);
        let placed = place_panel(&left, point(28.0, 600.0), 300.0);
        assert_eq!(placed, window_rect(56, 426, 1.0, 300));

        let right = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1864.0, 1080.0), 1.0);
        let placed = place_panel(&right, point(1890.0, 1040.0), 300.0);
        assert_eq!(placed, window_rect(1396, 732, 1.0, 300));
    }

    #[test]
    fn mixed_scale_monitor_uses_its_own_scale_and_work_area() {
        let scaled = monitor(
            (2560.0, 0.0, 1920.0, 1080.0),
            (2560.0, 0.0, 1920.0, 1040.0),
            1.5,
        );
        let placed = place_panel(&scaled, point(4360.0, 1060.0), 360.0);
        assert_eq!(placed, window_rect(3778, 428, 1.5, 360));
        assert_eq!(
            card_rect(placed, 1.5),
            Rect { x: 3814.0, y: 464.0, width: 630.0, height: 540.0 }
        );
    }

    #[test]
    fn secondary_monitor_left_of_primary_keeps_negative_coordinates() {
        let left = monitor((-1920.0, 0.0, 1920.0, 1080.0), (-1920.0, 25.0, 1920.0, 1020.0), 1.0);
        let placed = place_panel(&left, point(-300.0, 10.0), 400.0);
        assert_eq!(placed, window_rect(-534, 25, 1.0, 400));
    }

    /// A work area smaller than the natural frame shrinks the window, not the
    /// inset: the card stays one shadow margin away from every edge the window
    /// touches, because the clamp always moves the whole window.
    #[test]
    fn a_narrow_work_area_shrinks_the_window_and_keeps_the_card_inset() {
        let small = monitor((0.0, 0.0, 800.0, 480.0), (0.0, 0.0, 800.0, 440.0), 1.0);
        let placed = place_panel(&small, point(700.0, 460.0), 600.0);
        // The width still fits, so the card keeps 420; the height fills the
        // 440 window allowance and the card ends one inset above the edge.
        assert_eq!(placed, window_rect(332, 0, 1.0, 392));
        let card = card_rect(placed, 1.0);
        assert_eq!(card.width, 420.0, "the card keeps its width on a small work area");
        assert_eq!(card.y, margin(), "the card keeps the inset below the top edge");
        assert_eq!(
            card.bottom(),
            small.work_area.bottom() - margin(),
            "the card keeps the inset above the bottom edge"
        );
        assert!(card.x >= 0.0 && card.right() <= 800.0);

        let tiny = monitor((0.0, 0.0, 360.0, 300.0), (0.0, 0.0, 360.0, 260.0), 1.0);
        let placed = place_panel(&tiny, point(330.0, 280.0), 500.0);
        // A 360px wide work area cannot host the 468px window, so the window
        // shrinks to the work area and the card shrinks with it instead of
        // hanging off the screen.
        assert_eq!(
            placed,
            PanelPlacement { x: 0, y: 0, width: 360, height: 260 }
        );
        let card = card_rect(placed, 1.0);
        assert_eq!(card.width, 312.0, "the card shrinks with the work area");
        assert_eq!(card.x, margin());
        assert_eq!(card.right(), tiny.work_area.right() - margin());
        assert_eq!(card.height, 212.0);
        assert_eq!(card.bottom(), tiny.work_area.bottom() - margin());
    }

    /// The window is what the work area clamps, so a card pushed against an
    /// edge still keeps a full shadow margin to it. The gap comes from the
    /// transparent inset, not from a separate card-only margin.
    #[test]
    fn a_clamped_window_puts_the_card_one_shadow_margin_from_the_edge() {
        let top = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0);
        let card = card_rect(place_panel(&top, point(1600.0, 20.0), 320.0), 1.0);
        assert_eq!(card.y, top.work_area.y + margin());

        let right = card_rect(place_panel(&top, point(1919.0, 20.0), 320.0), 1.0);
        assert_eq!(
            right.right(),
            top.work_area.right() - margin(),
            "the card keeps its inset from the work-area edge"
        );

        let bottom = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0);
        let card = card_rect(place_panel(&bottom, point(1800.0, 1056.0), 340.0), 1.0);
        assert_eq!(card.bottom(), bottom.work_area.bottom() - margin());

        let left = monitor((0.0, 0.0, 1920.0, 1080.0), (56.0, 0.0, 1864.0, 1080.0), 1.0);
        let card = card_rect(place_panel(&left, point(28.0, 600.0), 300.0), 1.0);
        assert_eq!(card.x, left.work_area.x + margin());
    }

    /// The card cap is one formula: the work-area height minus the two shadow
    /// insets, capped at the 680 card height. The shell selftest and the
    /// runtime resize must both read it from here.
    #[test]
    fn max_content_height_is_the_shared_card_cap_formula() {
        assert_eq!(max_content_height(1040.0), PANEL_MAX_HEIGHT);
        assert_eq!(max_content_height(440.0), 392.0);
        assert_eq!(max_content_height(260.0), 212.0);
        assert_eq!(content_extent(440.0), 392.0);
        assert_eq!(window_height_for_content(392.0), 440.0);
        assert_eq!(
            window_height_for_content(PANEL_DEFAULT_HEIGHT),
            window_initial_height()
        );
        assert_eq!(window_initial_height(), 668.0, "620 card plus two insets");
        assert_eq!(window_max_height(), 728.0, "680 card plus two insets");
    }

    #[test]
    fn height_is_capped_at_680_and_has_a_usable_floor() {
        let m = monitor((0.0, 0.0, 2560.0, 1440.0), (0.0, 50.0, 2560.0, 1360.0), 1.0);
        let tall = place_panel(&m, point(2200.0, 25.0), 1200.0);
        assert_eq!(tall.height, 728);
        assert_eq!(tall.height - 2 * margin() as u32, 680, "the card is capped at 680");
        let short = place_panel(&m, point(2200.0, 25.0), 40.0);
        assert_eq!(short.height, 208);
        assert_eq!(short.height - 2 * margin() as u32, PANEL_MIN_HEIGHT as u32);
    }

    #[test]
    fn the_window_keeps_room_for_a_24_pixel_shadow_around_the_card() {
        let m = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0);
        let placed = place_panel(&m, point(1600.0, 20.0), 320.0);
        assert_eq!(placed.width as f64, window_width(), "window = card + two insets");
        assert_eq!(placed.width as f64 - 2.0 * margin(), PANEL_WIDTH);
        assert_eq!(placed.height as f64 - 2.0 * margin(), 320.0);
        assert_eq!(margin(), 24.0);
    }

    #[test]
    fn the_whole_window_stays_inside_the_work_area_so_no_inset_swallows_clicks() {
        let cases = [
            monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0),
            monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0),
            monitor((0.0, 0.0, 1920.0, 1080.0), (56.0, 0.0, 1864.0, 1080.0), 1.0),
            monitor((0.0, 0.0, 1440.0, 900.0), (0.0, 25.0, 1440.0, 775.0), 2.0),
            monitor((0.0, 0.0, 360.0, 300.0), (0.0, 0.0, 360.0, 260.0), 2.0),
        ];
        for m in cases {
            for anchor in [None, point(m.bounds.right() - 30.0, m.bounds.y + 10.0)] {
                for desired in [120.0, 400.0, 900.0] {
                    let placed = place_panel(&m, anchor, desired);
                    let eps = 1.5;
                    let left = placed.x as f64;
                    let top = placed.y as f64;
                    let right = left + placed.width as f64;
                    let bottom = top + placed.height as f64;
                    assert!(
                        left >= m.work_area.x - eps
                            && top >= m.work_area.y - eps
                            && right <= m.work_area.right() + eps
                            && bottom <= m.work_area.bottom() + eps,
                        "window {placed:?} escapes work area {:?}",
                        m.work_area
                    );
                    let inset = margin() * m.scale_factor;
                    let card = card_rect(placed, m.scale_factor);
                    assert!(
                        card.x >= m.work_area.x + inset - eps
                            && card.y >= m.work_area.y + inset - eps
                            && card.right() <= m.work_area.right() - inset + eps
                            && card.bottom() <= m.work_area.bottom() - inset + eps,
                        "card {card:?} escapes work area {:?}",
                        m.work_area
                    );
                    assert!(card.height <= PANEL_MAX_HEIGHT * m.scale_factor + 1.0);
                }
            }
        }
    }

    #[test]
    fn bar_edge_is_taken_from_the_icon_inset_or_the_work_area_insets() {
        let mac = monitor((0.0, 0.0, 1440.0, 900.0), (0.0, 25.0, 1440.0, 775.0), 1.0);
        assert_eq!(detect_bar_edge(&mac, point(1200.0, 12.0)), BarEdge::Top);
        assert_eq!(detect_bar_edge(&mac, point(1200.0, 870.0)), BarEdge::Bottom);
        assert_eq!(detect_bar_edge(&mac, None), BarEdge::Top);

        let bottom = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0);
        assert_eq!(detect_bar_edge(&bottom, point(1800.0, 1056.0)), BarEdge::Bottom);

        let side = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1864.0, 1080.0), 1.0);
        assert_eq!(detect_bar_edge(&side, point(1890.0, 500.0)), BarEdge::Right);

        let borderless = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1080.0), 1.0);
        assert_eq!(detect_bar_edge(&borderless, point(1900.0, 1070.0)), BarEdge::Bottom);
        assert_eq!(detect_bar_edge(&borderless, point(1900.0, 10.0)), BarEdge::Top);
        assert_eq!(detect_bar_edge(&borderless, point(10.0, 540.0)), BarEdge::Left);
    }

    #[test]
    fn monitor_selection_follows_the_anchor_then_the_nearest_monitor() {
        let primary = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1040.0), 1.0);
        let secondary = monitor(
            (1920.0, 0.0, 2560.0, 1440.0),
            (1920.0, 0.0, 2560.0, 1400.0),
            1.5,
        );
        let monitors = vec![primary, secondary];
        assert_eq!(monitor_for_point(&monitors, point(100.0, 100.0)), 0);
        assert_eq!(monitor_for_point(&monitors, point(2200.0, 100.0)), 1);
        assert_eq!(monitor_for_point(&monitors, point(-500.0, -200.0)), 0);
        assert_eq!(monitor_for_point(&monitors, point(5000.0, 100.0)), 1);
        assert_eq!(monitor_for_point(&monitors, None), 0);
    }

    #[test]
    fn ensure_visible_keeps_a_visible_window_and_rescues_an_offscreen_one() {
        let primary = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1040.0), 1.0);
        let secondary = monitor(
            (1920.0, 0.0, 2560.0, 1440.0),
            (1920.0, 0.0, 2560.0, 1360.0),
            1.5,
        );
        let monitors = vec![primary, secondary];
        let visible = PanelPlacement { x: 2200, y: 200, width: 702, height: 612 };
        assert_eq!(ensure_visible(&monitors, visible, 360.0), None);

        let offscreen = PanelPlacement { x: 6000, y: 100, width: 702, height: 612 };
        assert_eq!(
            ensure_visible(&monitors, offscreen, 360.0),
            Some(window_rect(3778, 100, 1.5, 360))
        );

        let barely = PanelPlacement { x: 100, y: 1030, width: 468, height: 348 };
        let fixed = ensure_visible(&monitors, barely, 300.0).expect("header not visible");
        assert_eq!(fixed, window_rect(100, 692, 1.0, 300));
        assert!(fixed.x as i64 + fixed.width as i64 <= 1920);
    }

    #[test]
    fn every_placement_stays_inside_the_work_area_for_many_anchor_points() {
        let cases = [
            monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0),
            monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0),
            monitor((0.0, 0.0, 1920.0, 1080.0), (56.0, 0.0, 1864.0, 1080.0), 1.0),
            monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1864.0, 1080.0), 1.0),
            monitor((0.0, 0.0, 1440.0, 900.0), (0.0, 25.0, 1440.0, 775.0), 2.0),
            monitor((0.0, 0.0, 360.0, 300.0), (0.0, 0.0, 360.0, 260.0), 2.0),
        ];
        for m in cases {
            for anchor in [
                None,
                point(m.bounds.x - 50.0, m.bounds.y - 50.0),
                point(m.bounds.x + 1.0, m.bounds.y + 1.0),
                point(m.bounds.right() - 1.0, m.bounds.bottom() - 1.0),
                point(m.bounds.x + m.bounds.width / 2.0, m.bounds.y + m.bounds.height / 2.0),
                point(m.bounds.right() + 500.0, m.bounds.bottom() + 500.0),
            ] {
                for desired in [10.0, 320.0, 900.0] {
                    let p = place_panel(&m, anchor, desired);
                    let left = p.x as f64;
                    let top = p.y as f64;
                    let right = left + p.width as f64;
                    let bottom = top + p.height as f64;
                    let eps = 1.5;
                    assert!(
                        left >= m.work_area.x - eps
                            && top >= m.work_area.y - eps
                            && right <= m.work_area.right() + eps
                            && bottom <= m.work_area.bottom() + eps,
                        "placement {p:?} escapes work area {:?} for anchor {anchor:?} desired {desired}",
                        m.work_area
                    );
                    assert!(
                        p.height as f64
                            <= (PANEL_MAX_HEIGHT + 2.0 * margin()) * m.scale_factor + 1.0
                    );
                }
            }
        }
    }

    #[test]
    fn detached_placement_keeps_the_position_inside_the_same_monitor_work_area() {
        let primary = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1040.0), 1.0);
        let secondary = monitor(
            (1920.0, 0.0, 2560.0, 1440.0),
            (1920.0, 0.0, 2560.0, 1360.0),
            1.5,
        );
        let monitors = vec![primary, secondary];
        assert_eq!(
            place_detached(&monitors, (3838, 800), 300.0),
            Some(window_rect(3778, 800, 1.5, 300))
        );
        assert_eq!(
            place_detached(&monitors, (1900, 1038), 300.0),
            Some(window_rect(1452, 692, 1.0, 300))
        );
    }

    #[test]
    fn a_dragged_window_that_already_fits_keeps_its_exact_position() {
        let primary = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1040.0), 1.0);
        let monitors = vec![primary];
        let recorded = (700, 300);
        let placed = place_detached(&monitors, recorded, 420.0).expect("primary monitor");
        assert_eq!((placed.x, placed.y), recorded, "layout must not drift the dragged window");
        let card = card_rect(placed, 1.0);
        assert_eq!(card.width, 420.0);
        assert_eq!(card.height, 420.0);
    }

    #[test]
    fn detached_placement_recovers_from_a_disconnected_monitor() {
        let primary = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1040.0), 1.0);
        let secondary = monitor(
            (1920.0, 0.0, 2560.0, 1440.0),
            (1920.0, 0.0, 2560.0, 1360.0),
            1.5,
        );
        let monitors = vec![primary, secondary];
        assert_eq!(
            place_detached(&monitors, (6000, 100), 360.0),
            Some(window_rect(3778, 100, 1.5, 360))
        );
        assert_eq!(
            place_detached(&monitors, (-5000, 100), 300.0),
            Some(window_rect(0, 100, 1.0, 300))
        );
        assert_eq!(place_detached(&[], (0, 0), 300.0), None);
    }
}
