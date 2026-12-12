//! 主窗口和旁边窗口的定位计算（物理像素）：任务栏所在的边、贴近托盘的位置、滑入 / 滑出的位置、面板高度。

use tauri::{PhysicalPosition, PhysicalSize};

use super::PanelAnchor;
use super::win32::autohide_taskbar;
use crate::config::{PopupDirection, PopupStyle};

/// 窗口与任务栏之间的间距（物理像素，按 DPI 缩放前为 12 px）。
const MARGIN: f64 = 12.0;

/// 矩形（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub(super) fn right(&self) -> f64 {
        self.x + self.width
    }

    pub(super) fn bottom(&self) -> f64 {
        self.y + self.height
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

/// 窗口中可见的部分（面板），相对窗口左上角，物理像素。滑入 / 滑出按它计算，
/// 窗口里透明的部分不算，否则面板要多走一大段才进出屏幕。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Visible {
    pub(super) top: i32,
    pub(super) width: i32,
    pub(super) height: i32,
}

impl Visible {
    /// 整个窗口都可见（面板占满窗口）。
    pub(super) fn whole(size: (i32, i32)) -> Self {
        Self {
            top: 0,
            width: size.0,
            height: size.1,
        }
    }
}

/// 由显示器区域与工作区的差异判断任务栏所在的边。自动隐藏的任务栏已在 `monitor_rects` 中
/// 留出厚度（见 `reserve_autohide_taskbar`）；仍没有差异时（取不到任务栏信息）默认为底部。
pub(super) fn taskbar_edge(monitor: Rect, work_area: Rect) -> Edge {
    let gaps = [
        (Edge::Bottom, monitor.bottom() - work_area.bottom()),
        (Edge::Top, work_area.y - monitor.y),
        (Edge::Left, work_area.x - monitor.x),
        (Edge::Right, monitor.right() - work_area.right()),
    ];
    gaps.into_iter()
        .filter(|(_, gap)| *gap > 0.0)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map_or(Edge::Bottom, |(edge, _)| edge)
}

/// 窗口滑入 / 滑出所在的一侧：从这一侧进入，向这一侧离开。“自动”时为任务栏所在的边。
pub(super) fn popup_edge(direction: PopupDirection, monitor: Rect, work_area: Rect) -> Edge {
    match direction {
        PopupDirection::Auto => taskbar_edge(monitor, work_area),
        PopupDirection::FromBottom => Edge::Bottom,
        PopupDirection::FromTop => Edge::Top,
        PopupDirection::FromLeft => Edge::Left,
        PopupDirection::FromRight => Edge::Right,
    }
}

/// 位于 `pos` 的窗口沿 `edge` 方向移到可见部分 `visible` 刚好完全离开显示器时的左上角位置。
pub(super) fn offscreen_position(
    edge: Edge,
    pos: (i32, i32),
    visible: Visible,
    monitor: Rect,
) -> (i32, i32) {
    let (x, y) = pos;
    match edge {
        Edge::Bottom => (x, monitor.bottom().round() as i32 - visible.top),
        Edge::Top => (x, monitor.y.round() as i32 - visible.top - visible.height),
        Edge::Left => (monitor.x.round() as i32 - visible.width, y),
        Edge::Right => (monitor.right().round() as i32, y),
    }
}

/// 滑入的起点：轻微滑入时从目标位置朝 `edge` 一侧偏移 `distance` 处开始，
/// 从屏幕边缘滑入时从屏幕外开始，无动画时就是目标位置。
pub(super) fn enter_start(
    style: PopupStyle,
    edge: Edge,
    target: (i32, i32),
    visible: Visible,
    monitor: Rect,
    distance: i32,
) -> (i32, i32) {
    let (x, y) = target;
    match (style, edge) {
        (PopupStyle::None, _) => target,
        (PopupStyle::SlideFromEdge, _) => offscreen_position(edge, target, visible, monitor),
        (PopupStyle::Slide, Edge::Bottom) => (x, y + distance),
        (PopupStyle::Slide, Edge::Top) => (x, y - distance),
        (PopupStyle::Slide, Edge::Left) => (x - distance, y),
        (PopupStyle::Slide, Edge::Right) => (x + distance, y),
    }
}

/// 显示器区域与工作区（物理像素）。
pub(crate) fn monitor_rects(monitor: &tauri::Monitor) -> (Rect, Rect) {
    let to_rect = |pos: PhysicalPosition<i32>, size: PhysicalSize<u32>| Rect {
        x: pos.x.into(),
        y: pos.y.into(),
        width: size.width.into(),
        height: size.height.into(),
    };
    let area = monitor.work_area();
    let screen = to_rect(*monitor.position(), *monitor.size());
    let mut work_area = reserve_autohide_taskbar(
        screen,
        to_rect(area.position, area.size),
        autohide_taskbar(),
    );
    // 仅开发版：`VOLUME_MIXER_TASKBAR=top` 时当作任务栏在上方（把工作区移到屏幕底部），
    // 用来在不移动任务栏的情况下查看面板从上往下展开的样子。
    if cfg!(debug_assertions) && std::env::var("VOLUME_MIXER_TASKBAR").as_deref() == Ok("top") {
        work_area.y = screen.bottom() - work_area.height;
    }
    (screen, work_area)
}

/// 任务栏自动隐藏时工作区等于整个显示器：在任务栏所在的边留出它的厚度，面板贴着弹出后的任务栏，
/// 不被它盖住，也能据此判断任务栏在哪条边。任务栏不在这台显示器上时不变。
pub(super) fn reserve_autohide_taskbar(
    screen: Rect,
    work_area: Rect,
    taskbar: Option<(Edge, Rect)>,
) -> Rect {
    let Some((edge, bar)) = taskbar else {
        return work_area;
    };
    let overlaps = bar.x < screen.right()
        && bar.right() > screen.x
        && bar.y < screen.bottom()
        && bar.bottom() > screen.y;
    if !overlaps {
        return work_area;
    }
    let mut area = work_area;
    match edge {
        Edge::Bottom => area.height = area.bottom().min(screen.bottom() - bar.height) - area.y,
        Edge::Top => {
            let top = area.y.max(screen.y + bar.height);
            area.height = area.bottom() - top;
            area.y = top;
        }
        Edge::Right => area.width = area.right().min(screen.right() - bar.width) - area.x,
        Edge::Left => {
            let left = area.x.max(screen.x + bar.width);
            area.width = area.right() - left;
            area.x = left;
        }
    }
    area
}

/// 计算窗口左上角位置：贴近任务栏，水平（或垂直）方向对齐托盘图标，并限制在工作区内。
pub(super) fn position_near_tray(
    tray: Rect,
    window_width: f64,
    window_height: f64,
    monitor: Rect,
    work_area: Rect,
    scale: f64,
) -> (f64, f64) {
    let margin = MARGIN * scale;
    let clamp_x = |x: f64| {
        x.min(work_area.right() - window_width - margin)
            .max(work_area.x + margin)
    };
    let clamp_y = |y: f64| {
        y.min(work_area.bottom() - window_height - margin)
            .max(work_area.y + margin)
    };
    let center_x = tray.x + tray.width / 2.0 - window_width / 2.0;
    let center_y = tray.y + tray.height / 2.0 - window_height / 2.0;

    match taskbar_edge(monitor, work_area) {
        Edge::Bottom => (
            clamp_x(center_x),
            work_area.bottom() - window_height - margin,
        ),
        Edge::Top => (clamp_x(center_x), work_area.y + margin),
        Edge::Left => (work_area.x + margin, clamp_y(center_y)),
        Edge::Right => (work_area.right() - window_width - margin, clamp_y(center_y)),
    }
}

/// 设置窗口、详情浮窗左上角位置（物理像素）：优先放在 `main` 左侧，放不下时放右侧；
/// 两边都放不下（极窄的屏幕）时贴住空间较大一侧的工作区边缘，与 `main` 重叠，尽量少盖住它。
/// 上边缘尽量放在 `top`，并限制在工作区内。
pub(crate) fn position_beside(
    main: Rect,
    work_area: Rect,
    width: f64,
    height: f64,
    gap: f64,
    top: f64,
) -> (f64, f64) {
    let left = main.x - gap - width;
    let right = main.right() + gap;
    let x = if left >= work_area.x {
        left
    } else if right + width <= work_area.right() {
        right
    } else if main.x - work_area.x >= work_area.right() - main.right() {
        work_area.x
    } else {
        (work_area.right() - width).max(work_area.x)
    };
    let y = top.min(work_area.bottom() - height).max(work_area.y);
    (x, y)
}

/// 轻微滑入的距离（物理像素）：一小段，避免窗口从屏幕边缘整段飞入。
pub(super) fn slide_distance(scale: f64) -> i32 {
    (24.0 * scale).round() as i32
}

/// 窗口最小高度的下限（逻辑像素）：再矮就放不下标题栏和总音量。
const MIN_HEIGHT: f64 = 160.0;

/// 根据内容高度计算窗口高度（物理像素）：不低于最小高度，不超过最大高度，也不超出工作区
/// （留出与任务栏的间距）。`limits` 为设置中的最小高度、最大高度（占屏幕高度的百分比）；
/// 最小高度另有 `MIN_HEIGHT` 的下限，比最大高度还高时以最大高度为准。
pub(super) fn fitted_height(
    content: f64,
    scale: f64,
    screen_height: f64,
    work_area_height: f64,
    limits: (u32, u32),
) -> u32 {
    let (min_percent, max_percent) = limits;
    let max = (screen_height * f64::from(max_percent) / 100.0)
        .min(work_area_height - 2.0 * MARGIN * scale);
    let min = (screen_height * f64::from(min_percent) / 100.0)
        .max(MIN_HEIGHT * scale)
        .min(max);
    // 向上取整：窗口哪怕比内容矮不到 1 px，滚动区也会出现滚动条。
    (content * scale).clamp(min, max).ceil() as u32
}

/// 面板贴着窗口的哪条边：任务栏在底部或顶部时贴着任务栏一侧。任务栏在左右两侧时窗口在托盘旁
/// 垂直居中、限制在工作区内，托盘在下半部分时贴着底边，否则贴着顶边。Windows 的托盘在竖向任务栏
/// 的底端，这时窗口底边被工作区限制住，面板底边和原来按内容高度调整窗口时的位置相同。
pub(super) fn panel_anchor(taskbar: Edge, tray: Option<Rect>, work_area: Rect) -> PanelAnchor {
    match taskbar {
        Edge::Bottom => PanelAnchor::Bottom,
        Edge::Top => PanelAnchor::Top,
        Edge::Left | Edge::Right => match tray {
            Some(tray) if tray.y + tray.height / 2.0 < work_area.y + work_area.height / 2.0 => {
                PanelAnchor::Top
            }
            _ => PanelAnchor::Bottom,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: f64 = 380.0;
    const H: f64 = 520.0;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    /// 1920×1080 显示器。
    const MONITOR: Rect = Rect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };

    /// 默认的高度设置：最小只受 160 px 的下限限制，最大为屏幕高度的 80%。
    const DEFAULT_LIMITS: (u32, u32) = (0, 80);

    #[test]
    fn 高度按设置中的最小和最大限制() {
        // 1080p、100% 缩放、工作区高 1032；最小为屏幕的 30%（324），最大为 50%（540）。
        assert_eq!(fitted_height(50.0, 1.0, 1080.0, 1032.0, (30, 50)), 324);
        assert_eq!(fitted_height(400.0, 1.0, 1080.0, 1032.0, (30, 50)), 400);
        assert_eq!(fitted_height(5000.0, 1.0, 1080.0, 1032.0, (30, 50)), 540);
        // 都按屏幕的物理像素算，不随缩放变化。
        assert_eq!(fitted_height(50.0, 1.5, 1080.0, 1032.0, (30, 50)), 324);
        assert_eq!(fitted_height(5000.0, 1.5, 1080.0, 1032.0, (30, 50)), 540);
        // 最小高度设得很小时，仍不低于 160 逻辑像素。
        assert_eq!(fitted_height(50.0, 1.0, 1080.0, 1032.0, (5, 50)), 160);
        assert_eq!(fitted_height(50.0, 1.5, 1080.0, 1032.0, (5, 50)), 240);
        // 100% 也不超出工作区（留出与任务栏的间距）。
        assert_eq!(fitted_height(5000.0, 1.0, 1080.0, 1032.0, (30, 100)), 1008);
        // 最小高度比最大高度还高时以最大高度为准。
        assert_eq!(fitted_height(50.0, 1.0, 1080.0, 1032.0, (80, 20)), 216);
    }

    #[test]
    fn 高度随内容变化并有下限() {
        // 1080p、100% 缩放、工作区高 1032
        assert_eq!(
            fitted_height(300.0, 1.0, 1080.0, 1032.0, DEFAULT_LIMITS),
            300
        );
        assert_eq!(
            fitted_height(50.0, 1.0, 1080.0, 1032.0, DEFAULT_LIMITS),
            160,
            "不低于最小高度"
        );
    }

    #[test]
    fn 高度不超过屏幕的五分之四() {
        assert_eq!(
            fitted_height(5000.0, 1.0, 1080.0, 1032.0, DEFAULT_LIMITS),
            864
        );
    }

    #[test]
    fn 高度按缩放比例换算为物理像素() {
        // 4K、200% 缩放：逻辑 300 → 物理 600
        assert_eq!(
            fitted_height(300.0, 2.0, 2160.0, 2064.0, DEFAULT_LIMITS),
            600
        );
        assert_eq!(
            fitted_height(5000.0, 2.0, 2160.0, 2064.0, DEFAULT_LIMITS),
            1728
        );
    }

    #[test]
    fn 工作区很矮时高度不超出工作区() {
        // 任务栏很高，工作区只剩 700：上限为 700 - 2×12
        assert_eq!(
            fitted_height(5000.0, 1.0, 1080.0, 700.0, DEFAULT_LIMITS),
            676
        );
    }

    #[test]
    fn 任务栏在底部时窗口贴在托盘图标上方() {
        let work = rect(0.0, 0.0, 1920.0, 1032.0);
        let tray = rect(1700.0, 1040.0, 32.0, 32.0);
        let (x, y) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(x, 1716.0 - W / 2.0);
        assert_eq!(y, 1032.0 - H - 12.0);
    }

    #[test]
    fn 托盘靠近屏幕右缘时窗口不超出工作区() {
        let work = rect(0.0, 0.0, 1920.0, 1032.0);
        let tray = rect(1880.0, 1040.0, 32.0, 32.0);
        let (x, _) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(x, 1920.0 - W - 12.0);
    }

    #[test]
    fn 任务栏在顶部时窗口贴在工作区顶部() {
        let work = rect(0.0, 48.0, 1920.0, 1032.0);
        let tray = rect(1700.0, 8.0, 32.0, 32.0);
        let (_, y) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(y, 48.0 + 12.0);
    }

    #[test]
    fn 任务栏在左侧时窗口贴在工作区左侧并对齐图标() {
        let work = rect(64.0, 0.0, 1856.0, 1080.0);
        let tray = rect(16.0, 900.0, 32.0, 32.0);
        let (x, y) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(x, 64.0 + 12.0);
        assert_eq!(y, 1080.0 - H - 12.0, "图标靠近底部时被限制在工作区内");
    }

    #[test]
    fn 工作区等于显示器且取不到任务栏信息时按底部处理() {
        let tray = rect(1700.0, 1040.0, 32.0, 32.0);
        let (_, y) = position_near_tray(tray, W, H, MONITOR, MONITOR, 1.0);
        assert_eq!(y, 1080.0 - H - 12.0);
    }

    #[test]
    fn 自动隐藏的任务栏在底部时面板不盖住它() {
        let bar = rect(0.0, 1032.0, 1920.0, 48.0);
        let work = reserve_autohide_taskbar(MONITOR, MONITOR, Some((Edge::Bottom, bar)));
        assert_eq!(work, rect(0.0, 0.0, 1920.0, 1032.0));
        let tray = rect(1700.0, 1040.0, 32.0, 32.0);
        let (_, y) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(y, 1032.0 - H - 12.0);
    }

    #[test]
    fn 自动隐藏的任务栏在顶部时面板贴着顶部() {
        // 隐藏时任务栏大部分在屏幕外，只按厚度留出位置。
        let bar = rect(0.0, -46.0, 1920.0, 48.0);
        let work = reserve_autohide_taskbar(MONITOR, MONITOR, Some((Edge::Top, bar)));
        assert_eq!(work, rect(0.0, 48.0, 1920.0, 1032.0));
        let tray = rect(1700.0, 8.0, 32.0, 32.0);
        let (x, y) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(y, 48.0 + 12.0);
        assert_eq!(x, 1716.0 - W / 2.0);
    }

    #[test]
    fn 自动隐藏的任务栏在左侧时面板贴着左侧() {
        let bar = rect(0.0, 0.0, 64.0, 1080.0);
        let work = reserve_autohide_taskbar(MONITOR, MONITOR, Some((Edge::Left, bar)));
        assert_eq!(work, rect(64.0, 0.0, 1856.0, 1080.0));
        let tray = rect(16.0, 1000.0, 32.0, 32.0);
        let (x, _) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(x, 64.0 + 12.0);
    }

    #[test]
    fn 自动隐藏的任务栏在右侧时面板贴着右侧() {
        let bar = rect(1856.0, 0.0, 64.0, 1080.0);
        let work = reserve_autohide_taskbar(MONITOR, MONITOR, Some((Edge::Right, bar)));
        assert_eq!(work, rect(0.0, 0.0, 1856.0, 1080.0));
        let tray = rect(1872.0, 1000.0, 32.0, 32.0);
        let (x, _) = position_near_tray(tray, W, H, MONITOR, work, 1.0);
        assert_eq!(x, 1856.0 - W - 12.0);
    }

    #[test]
    fn 任务栏不在这台显示器上时工作区不变() {
        let other = rect(1920.0, 0.0, 1920.0, 1080.0);
        let bar = rect(0.0, 1032.0, 1920.0, 48.0);
        let work = reserve_autohide_taskbar(other, other, Some((Edge::Bottom, bar)));
        assert_eq!(work, other);
    }

    #[test]
    fn 未自动隐藏时工作区已扣除任务栏不再重复扣除() {
        let work = rect(0.0, 0.0, 1920.0, 1032.0);
        let bar = rect(0.0, 1032.0, 1920.0, 48.0);
        assert_eq!(
            reserve_autohide_taskbar(MONITOR, work, Some((Edge::Bottom, bar))),
            work
        );
    }

    #[test]
    fn 间距随缩放比例放大() {
        let work = rect(0.0, 0.0, 3840.0, 2064.0);
        let monitor = rect(0.0, 0.0, 3840.0, 2160.0);
        let tray = rect(3400.0, 2080.0, 64.0, 64.0);
        let (_, y) = position_near_tray(tray, W, H, monitor, work, 2.0);
        assert_eq!(y, 2064.0 - H - 24.0);
    }

    #[test]
    fn 自动方向跟随任务栏所在的边() {
        let cases = [
            (rect(0.0, 0.0, 1920.0, 1032.0), Edge::Bottom),
            (rect(0.0, 48.0, 1920.0, 1032.0), Edge::Top),
            (rect(64.0, 0.0, 1856.0, 1080.0), Edge::Left),
            (rect(0.0, 0.0, 1856.0, 1080.0), Edge::Right),
        ];
        for (work, edge) in cases {
            assert_eq!(popup_edge(PopupDirection::Auto, MONITOR, work), edge);
        }
    }

    #[test]
    fn 指定方向时不看任务栏位置() {
        let top_taskbar = rect(0.0, 48.0, 1920.0, 1032.0);
        assert_eq!(
            popup_edge(PopupDirection::FromBottom, MONITOR, top_taskbar),
            Edge::Bottom
        );
        assert_eq!(
            popup_edge(PopupDirection::FromRight, MONITOR, top_taskbar),
            Edge::Right
        );
    }

    #[test]
    fn 滑出时刚好完全离开屏幕() {
        let (pos, size) = ((1500, 60), Visible::whole((380, 520)));
        assert_eq!(
            offscreen_position(Edge::Bottom, pos, size, MONITOR),
            (1500, 1080)
        );
        assert_eq!(
            offscreen_position(Edge::Top, pos, size, MONITOR),
            (1500, -520)
        );
        assert_eq!(
            offscreen_position(Edge::Left, pos, size, MONITOR),
            (-380, 60)
        );
        assert_eq!(
            offscreen_position(Edge::Right, pos, size, MONITOR),
            (1920, 60)
        );
    }

    #[test]
    fn 面板模式下按面板而不是整个窗口计算滑出位置() {
        // 窗口高 864，面板贴着底边、高 300（窗口顶部 564 px 是透明的）。
        let pos = (1500, 156);
        let bottom = Visible {
            top: 564,
            width: 380,
            height: 300,
        };
        assert_eq!(
            offscreen_position(Edge::Bottom, pos, bottom, MONITOR),
            (1500, 1080 - 564),
            "面板顶边刚好到屏幕底边"
        );
        assert_eq!(
            offscreen_position(Edge::Top, pos, bottom, MONITOR),
            (1500, -864),
            "面板底边刚好到屏幕顶边"
        );
        let top = Visible {
            top: 0,
            width: 380,
            height: 300,
        };
        assert_eq!(
            offscreen_position(Edge::Top, (1500, 60), top, MONITOR),
            (1500, -300),
            "面板贴着顶边时只需移出面板的高度"
        );
    }

    #[test]
    fn 面板贴着靠近托盘的一边() {
        // 任务栏在左侧，宽 48 px。
        let work_area = rect(48.0, 0.0, 1872.0, 1080.0);
        let tray_at = |y: f64| Some(rect(0.0, y, 48.0, 40.0));
        assert_eq!(
            panel_anchor(Edge::Bottom, None, MONITOR),
            PanelAnchor::Bottom
        );
        assert_eq!(
            panel_anchor(Edge::Top, tray_at(1000.0), MONITOR),
            PanelAnchor::Top
        );
        assert_eq!(
            panel_anchor(Edge::Left, tray_at(1030.0), work_area),
            PanelAnchor::Bottom,
            "竖向任务栏的托盘在底端时贴着底边"
        );
        assert_eq!(
            panel_anchor(Edge::Right, tray_at(10.0), work_area),
            PanelAnchor::Top
        );
        assert_eq!(
            panel_anchor(Edge::Left, None, work_area),
            PanelAnchor::Bottom
        );
    }

    #[test]
    fn 任务栏在左侧时面板底边与原来按内容高度调整窗口时相同() {
        let monitor = rect(0.0, 0.0, 1920.0, 1080.0);
        let work_area = rect(48.0, 0.0, 1872.0, 1080.0);
        let tray = rect(0.0, 1030.0, 48.0, 40.0);
        let max = fitted_height(
            f64::INFINITY,
            1.0,
            monitor.height,
            work_area.height,
            DEFAULT_LIMITS,
        ) as f64;
        // 原来：窗口高度等于面板高度。现在：窗口固定为最大高度，面板贴着底边。
        for panel in [200.0, 500.0, max] {
            let (_, old_y) = position_near_tray(tray, 400.0, panel, monitor, work_area, 1.0);
            let (_, new_y) = position_near_tray(tray, 400.0, max, monitor, work_area, 1.0);
            assert_eq!(old_y + panel, new_y + max, "面板高度 {panel}");
        }
    }

    #[test]
    fn 面板模式下窗口固定为最大高度() {
        assert_eq!(
            fitted_height(f64::INFINITY, 1.0, 1080.0, 1032.0, DEFAULT_LIMITS),
            864
        );
    }

    #[test]
    fn 副显示器上滑出到该显示器之外() {
        let monitor = rect(1920.0, -200.0, 1920.0, 1080.0);
        let (pos, size) = ((2000, 0), Visible::whole((380, 520)));
        assert_eq!(
            offscreen_position(Edge::Top, pos, size, monitor),
            (2000, -720)
        );
        assert_eq!(
            offscreen_position(Edge::Left, pos, size, monitor),
            (1540, 0)
        );
    }

    #[test]
    fn 轻微滑入从任务栏一侧偏移一小段() {
        let start = |edge| {
            enter_start(
                PopupStyle::Slide,
                edge,
                (100, 200),
                Visible::whole((380, 520)),
                MONITOR,
                24,
            )
        };
        assert_eq!(start(Edge::Bottom), (100, 224));
        assert_eq!(start(Edge::Top), (100, 176), "任务栏在顶部时从上方滑入");
        assert_eq!(start(Edge::Left), (76, 200));
        assert_eq!(start(Edge::Right), (124, 200));
    }

    #[test]
    fn 从屏幕边缘滑入从屏幕外开始() {
        let start = enter_start(
            PopupStyle::SlideFromEdge,
            Edge::Top,
            (100, 60),
            Visible::whole((380, 520)),
            MONITOR,
            24,
        );
        assert_eq!(start, (100, -520));
    }

    #[test]
    fn 无动画时直接在目标位置显示() {
        let start = enter_start(
            PopupStyle::None,
            Edge::Bottom,
            (100, 200),
            Visible::whole((380, 520)),
            MONITOR,
            24,
        );
        assert_eq!(start, (100, 200));
    }

    #[test]
    fn 副显示器坐标偏移时仍在该显示器内定位() {
        let monitor = rect(1920.0, 0.0, 1920.0, 1080.0);
        let work = rect(1920.0, 0.0, 1920.0, 1032.0);
        let tray = rect(3700.0, 1040.0, 32.0, 32.0);
        let (x, y) = position_near_tray(tray, W, H, monitor, work, 1.0);
        assert!(x >= 1920.0 && x + W <= 3840.0);
        assert_eq!(y, 1032.0 - H - 12.0);
    }

    /// 1920×1032 的工作区。
    const BESIDE_WORK: Rect = Rect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1032.0,
    };

    fn main_at(x: f64, y: f64, height: f64) -> Rect {
        rect(x, y, 340.0, height)
    }

    #[test]
    fn 旁边的窗口放在主窗口左侧() {
        let main = main_at(1568.0, 600.0, 420.0);
        let (x, y) = position_beside(main, BESIDE_WORK, 560.0, 640.0, 8.0, main.bottom() - 640.0);
        assert_eq!(x, 1568.0 - 8.0 - 560.0);
        assert_eq!(y, 1020.0 - 640.0);
    }

    #[test]
    fn 旁边的窗口左侧放不下时放右侧() {
        let main = main_at(100.0, 600.0, 420.0);
        let (x, _) = position_beside(main, BESIDE_WORK, 560.0, 640.0, 8.0, main.y);
        assert_eq!(x, 100.0 + 340.0 + 8.0);
    }

    #[test]
    fn 旁边的窗口两侧都放不下时贴住空间较大一侧() {
        let work = rect(0.0, 0.0, 900.0, 1032.0);
        let (x, _) = position_beside(main_at(548.0, 600.0, 420.0), work, 600.0, 640.0, 8.0, 0.0);
        assert_eq!(x, 0.0, "主窗口在右边：贴住左边");
        let (x, _) = position_beside(main_at(12.0, 600.0, 420.0), work, 600.0, 640.0, 8.0, 0.0);
        assert_eq!(x, 300.0, "主窗口在左边：贴住右边");
    }

    #[test]
    fn 旁边的窗口上边缘按要求的位置() {
        let main = main_at(1568.0, 12.0, 300.0);
        let (_, y) = position_beside(main, BESIDE_WORK, 560.0, 640.0, 8.0, main.y);
        assert_eq!(y, 12.0, "任务栏在顶部时顶边对齐");
        // 最大高度设为 100%：主窗口高 1008，中心在工作区上半，但面板贴着底边。
        let main = main_at(1568.0, 12.0, 1008.0);
        let (_, y) = position_beside(main, BESIDE_WORK, 560.0, 640.0, 8.0, main.bottom() - 640.0);
        assert_eq!(y, 1020.0 - 640.0);
        let main = main_at(1568.0, 400.0, 600.0);
        let (_, y) = position_beside(main, BESIDE_WORK, 300.0, 200.0, 8.0, main.y + 120.0);
        assert_eq!(y, 520.0, "详情浮窗与应用行对齐");
    }

    #[test]
    fn 旁边的窗口不超出工作区底部和顶部() {
        let main = main_at(1568.0, 400.0, 600.0);
        let (_, y) = position_beside(main, BESIDE_WORK, 300.0, 200.0, 8.0, main.y + 580.0);
        assert_eq!(y, 1032.0 - 200.0, "靠近底部时向上移");
        let main = main_at(1568.0, 900.0, 120.0);
        let (_, y) = position_beside(
            main,
            BESIDE_WORK,
            560.0,
            1100.0,
            8.0,
            main.bottom() - 1100.0,
        );
        assert_eq!(y, 0.0, "比工作区还高时贴住顶部");
    }
}
