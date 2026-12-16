//! Pure work-area geometry for the quick panel window.
//!
//! All monitor and window rectangles here are physical pixels in the global
//! desktop coordinate space Tauri reports. The planner converts each monitor
//! into its own logical frame using that monitor's scale factor, so mixed-DPI
//! setups place the 420 logical-pixel panel at the right physical size.

/// Logical width of the panel on screens wide enough to fit it.
pub const PANEL_WIDTH: f64 = 420.0;

/// Logical height cap of the panel.
pub const PANEL_MAX_HEIGHT: f64 = 680.0;

/// Logical floor used when reported content is shorter than a usable panel.
pub const PANEL_MIN_HEIGHT: f64 = 160.0;

/// Gap kept between the panel and the work-area edges, in logical pixels.
pub const WORK_AREA_MARGIN: f64 = 8.0;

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

fn logical_size(work_width: f64, work_height: f64, desired_height: f64) -> (f64, f64) {
    let available_width = (work_width - 2.0 * WORK_AREA_MARGIN).max(1.0);
    let available_height = (work_height - 2.0 * WORK_AREA_MARGIN).max(1.0);
    let width = PANEL_WIDTH.min(available_width).max(1.0);
    let max_height = PANEL_MAX_HEIGHT.min(available_height).max(1.0);
    let min_height = PANEL_MIN_HEIGHT.min(max_height);
    let desired = if desired_height.is_finite() {
        desired_height.max(0.0)
    } else {
        min_height
    };
    let height = clamp(desired, min_height, max_height);
    (width, height)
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
    desired_height_logical: f64,
) -> PanelPlacement {
    let scale = monitor.scale_factor.max(0.1);
    let bounds = monitor.bounds;
    let work = monitor.work_area;
    let work_x = (work.x - bounds.x) / scale;
    let work_y = (work.y - bounds.y) / scale;
    let work_width = work.width / scale;
    let work_height = work.height / scale;
    let (width, height) = logical_size(work_width, work_height, desired_height_logical);
    let margin = WORK_AREA_MARGIN;
    let edge = detect_bar_edge(monitor, anchor);
    let anchor_local = anchor.map(|p| Point {
        x: (p.x - bounds.x) / scale,
        y: (p.y - bounds.y) / scale,
    });
    let right_aligned = work_x + work_width - margin - width;

    let (preferred_x, preferred_y) = match edge {
        BarEdge::Top | BarEdge::Bottom => {
            let x = anchor_local
                .map(|a| a.x - width / 2.0)
                .unwrap_or(right_aligned);
            let y = match edge {
                BarEdge::Top => work_y + margin,
                _ => work_y + work_height - margin - height,
            };
            (x, y)
        }
        BarEdge::Left | BarEdge::Right => {
            let x = match edge {
                BarEdge::Left => work_x + margin,
                _ => work_x + work_width - margin - width,
            };
            let y = anchor_local
                .map(|a| a.y - height / 2.0)
                .unwrap_or(work_y + margin);
            (x, y)
        }
    };

    let min_x = work_x + margin;
    let max_x = work_x + work_width - margin - width;
    let min_y = work_y + margin;
    let max_y = work_y + work_height - margin - height;
    let x = clamp(preferred_x, min_x, max_x.max(min_x));
    let y = clamp(preferred_y, min_y, max_y.max(min_y));
    to_physical(monitor, x, y, width, height)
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
    let work = monitor.work_area;
    let work_x = (work.x - bounds.x) / scale;
    let work_y = (work.y - bounds.y) / scale;
    let work_width = work.width / scale;
    let work_height = work.height / scale;
    let (width, height) = logical_size(work_width, work_height, desired_height_logical);
    let margin = WORK_AREA_MARGIN;
    let preferred_x = (current_rect.x - bounds.x) / scale;
    let preferred_y = (current_rect.y - bounds.y) / scale;
    let min_x = work_x + margin;
    let max_x = work_x + work_width - margin - width;
    let min_y = work_y + margin;
    let max_y = work_y + work_height - margin - height;
    let x = clamp(preferred_x, min_x, max_x.max(min_x));
    let y = clamp(preferred_y, min_y, max_y.max(min_y));
    Some(to_physical(monitor, x, y, width, height))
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
    let work = monitor.work_area;
    let work_x = (work.x - bounds.x) / scale;
    let work_y = (work.y - bounds.y) / scale;
    let work_width = work.width / scale;
    let work_height = work.height / scale;
    let (width, height) = logical_size(work_width, work_height, desired_height_logical);
    let margin = WORK_AREA_MARGIN;
    let preferred_x = (position.0 as f64 - bounds.x) / scale;
    let preferred_y = (position.1 as f64 - bounds.y) / scale;
    let min_x = work_x + margin;
    let max_x = work_x + work_width - margin - width;
    let min_y = work_y + margin;
    let max_y = work_y + work_height - margin - height;
    let x = clamp(preferred_x, min_x, max_x.max(min_x));
    let y = clamp(preferred_y, min_y, max_y.max(min_y));
    Some(to_physical(monitor, x, y, width, height))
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

    #[test]
    fn top_bar_centers_on_the_icon_and_clamps_to_the_right_margin() {
        let m = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 40.0, 1920.0, 1040.0), 1.0);
        let left = place_panel(&m, point(1600.0, 20.0), 320.0);
        assert_eq!(
            left,
            PanelPlacement {
                x: 1390,
                y: 48,
                width: 420,
                height: 320
            }
        );
        let right = place_panel(&m, point(1900.0, 20.0), 320.0);
        assert_eq!(right.x, 1492, "1920 - 8 margin - 420 width");
        assert_eq!(right.y, 48);
    }

    #[test]
    fn bottom_taskbar_puts_the_panel_above_it_near_the_tray_icon() {
        let m = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1920.0, 1032.0), 1.0);
        let placed = place_panel(&m, point(1800.0, 1056.0), 340.0);
        assert_eq!(
            placed,
            PanelPlacement {
                x: 1492,
                y: 684,
                width: 420,
                height: 340
            }
        );
    }

    #[test]
    fn side_taskbars_put_the_panel_beside_them_and_clamp_vertically() {
        let left = monitor((0.0, 0.0, 1920.0, 1080.0), (56.0, 0.0, 1864.0, 1080.0), 1.0);
        let placed = place_panel(&left, point(28.0, 600.0), 300.0);
        assert_eq!(placed, PanelPlacement { x: 64, y: 450, width: 420, height: 300 });

        let right = monitor((0.0, 0.0, 1920.0, 1080.0), (0.0, 0.0, 1864.0, 1080.0), 1.0);
        let placed = place_panel(&right, point(1890.0, 1040.0), 300.0);
        assert_eq!(placed, PanelPlacement { x: 1436, y: 772, width: 420, height: 300 });
    }

    #[test]
    fn mixed_scale_monitor_uses_its_own_scale_and_work_area() {
        let scaled = monitor(
            (2560.0, 0.0, 1920.0, 1080.0),
            (2560.0, 0.0, 1920.0, 1040.0),
            1.5,
        );
        let placed = place_panel(&scaled, point(4360.0, 1060.0), 360.0);
        assert_eq!(
            placed,
            PanelPlacement {
                x: 3838,
                y: 488,
                width: 630,
                height: 540
            }
        );
    }

    #[test]
    fn secondary_monitor_left_of_primary_keeps_negative_coordinates() {
        let left = monitor((-1920.0, 0.0, 1920.0, 1080.0), (-1920.0, 25.0, 1920.0, 1020.0), 1.0);
        let placed = place_panel(&left, point(-300.0, 10.0), 400.0);
        assert_eq!(
            placed,
            PanelPlacement {
                x: -510,
                y: 33,
                width: 420,
                height: 400
            }
        );
    }

    #[test]
    fn small_screen_clamps_to_the_available_work_area() {
        let small = monitor((0.0, 0.0, 800.0, 480.0), (0.0, 0.0, 800.0, 440.0), 1.0);
        let placed = place_panel(&small, point(700.0, 460.0), 600.0);
        assert_eq!(placed, PanelPlacement { x: 372, y: 8, width: 420, height: 424 });
        assert!(placed.x >= 8);
        assert!(placed.y >= 8);
        assert!(placed.x as i64 + placed.width as i64 <= 792);
        assert!(placed.y as i64 + placed.height as i64 <= 432);

        let tiny = monitor((0.0, 0.0, 360.0, 300.0), (0.0, 0.0, 360.0, 260.0), 1.0);
        let placed = place_panel(&tiny, point(330.0, 280.0), 500.0);
        assert_eq!(placed, PanelPlacement { x: 8, y: 8, width: 344, height: 244 });
    }

    #[test]
    fn height_is_capped_at_680_and_has_a_usable_floor() {
        let m = monitor((0.0, 0.0, 2560.0, 1440.0), (0.0, 50.0, 2560.0, 1360.0), 1.0);
        assert_eq!(place_panel(&m, point(2200.0, 25.0), 1200.0).height, 680);
        assert_eq!(place_panel(&m, point(2200.0, 25.0), 40.0).height, PANEL_MIN_HEIGHT as u32);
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
        let visible = PanelPlacement { x: 2200, y: 200, width: 630, height: 540 };
        assert_eq!(ensure_visible(&monitors, visible, 360.0), None);

        let offscreen = PanelPlacement { x: 6000, y: 100, width: 630, height: 540 };
        assert_eq!(
            ensure_visible(&monitors, offscreen, 360.0),
            Some(PanelPlacement { x: 3838, y: 100, width: 630, height: 540 })
        );

        let barely = PanelPlacement { x: 100, y: 1030, width: 420, height: 300 };
        let fixed = ensure_visible(&monitors, barely, 300.0).expect("header not visible");
        assert!(fixed.y + fixed.height as i32 <= 1032, "panel must sit inside the work area: {fixed:?}");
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
            let margin = WORK_AREA_MARGIN * m.scale_factor;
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
                        left >= m.work_area.x + margin - eps
                            && top >= m.work_area.y + margin - eps
                            && right <= m.work_area.right() - margin + eps
                            && bottom <= m.work_area.bottom() - margin + eps,
                        "placement {p:?} escapes work area {:?} for anchor {anchor:?} desired {desired}",
                        m.work_area
                    );
                    assert!(p.height as f64 <= PANEL_MAX_HEIGHT * m.scale_factor + 1.0);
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
            Some(PanelPlacement {
                x: 3838,
                y: 800,
                width: 630,
                height: 450
            })
        );
        assert_eq!(
            place_detached(&monitors, (1900, 1038), 300.0),
            Some(PanelPlacement {
                x: 1492,
                y: 732,
                width: 420,
                height: 300
            })
        );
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
            Some(PanelPlacement {
                x: 3838,
                y: 100,
                width: 630,
                height: 540
            })
        );
        assert_eq!(
            place_detached(&monitors, (-5000, 100), 300.0),
            Some(PanelPlacement {
                x: 8,
                y: 100,
                width: 420,
                height: 300
            })
        );
        assert_eq!(place_detached(&[], (0, 0), 300.0), None);
    }
}
