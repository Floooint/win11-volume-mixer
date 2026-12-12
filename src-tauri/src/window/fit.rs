//! 主窗口的尺寸：按内容高度调整面板和可见区域、按设置调整宽度，并保持贴近托盘。

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};
use tauri_specta::Event;

use super::geometry::{
    Rect, Visible, fitted_height, monitor_rects, panel_anchor, position_near_tray, taskbar_edge,
};
use super::win32::{set_bounds, set_panel_region};
use super::{
    MAIN, Panel, PanelAnchor, PanelAnchorEvent, WindowFit, WindowState, remember_tray, state_of,
};
use crate::animation;
use crate::config::{Config, WIDTH_RANGE};

/// 设置中的窗口宽度（逻辑像素）。
pub(super) fn logical_width<R: Runtime, M: Manager<R>>(manager: &M) -> f64 {
    let width = manager.state::<Config>().read(|s| s.window_width);
    f64::from(width.clamp(*WIDTH_RANGE.start(), *WIDTH_RANGE.end()))
}

/// 设置中的窗口最小高度、最大高度（都是占屏幕高度的百分比）。
pub(super) fn height_limits<R: Runtime, M: Manager<R>>(manager: &M) -> (u32, u32) {
    manager
        .state::<Config>()
        .read(|s| (s.window_min_height_percent, s.window_max_height_percent))
}

/// 按显示器上当前的任务栏位置和托盘位置，面板应贴着的边。
pub(super) fn current_anchor(tray: Option<Rect>, monitor: &tauri::Monitor) -> PanelAnchor {
    let (screen, work_area) = monitor_rects(monitor);
    panel_anchor(taskbar_edge(screen, work_area), tray, work_area)
}

/// 打开窗口前、显示器的缩放变化后调用：按上次的内容高度重新调整面板、窗口和可见区域，面板改贴
/// 另一条边时通知前端。
///
/// 内容高度没变时前端不会再报告高度，而窗口高度和可见区域是按当时的显示器大小、缩放换算成物理像素的：
/// 分辨率、缩放变了，或托盘到了另一台显示器上，旧的像素值就不对了。缩放变大时页面跟着放大，可见区域
/// 还是原来的像素数，面板下半截会被裁掉（直角、没有滚动条）。任务栏移到另一边后面板也要改贴另一条边。
pub(super) fn refit<R: Runtime>(window: &WebviewWindow<R>, tray: Option<Rect>) {
    let state = state_of(window);
    let before = state.panel.lock().map(|p| p.anchor).unwrap_or_default();
    let content = state.content.lock().map(|c| *c).unwrap_or_default();
    // 还没调整过（窗口刚创建）时由前端第一次报告高度负责。
    if before == PanelAnchor::Fill || content <= 0.0 {
        return;
    }
    if let Some(tray) = tray {
        remember_tray(window, Some(tray));
    }
    let fit = fit_height(window, content);
    if fit.anchor != before
        && let Err(e) = (PanelAnchorEvent { anchor: fit.anchor }).emit_to(window.app_handle(), MAIN)
    {
        eprintln!("[window] 通知面板位置失败：{e}");
    }
}

/// 前端报告内容高度（逻辑像素）后调整面板和窗口，并保持贴近托盘。
///
/// 窗口固定为最大高度、贴着任务栏，面板贴着窗口底边或顶边（见 `panel_anchor`），
/// 内容高度变化时窗口不动，只有页面里的面板变高变矮（`use-fit-window-height.ts`）。
/// 窗口里面板以外的部分是透明的，并用窗口区域（`SetWindowRgn`）裁掉，鼠标点在那里会穿透到下面的窗口。
/// 这样做是因为逐帧改变窗口高度时，WebView2 比窗口边框晚约一帧重绘，旧画面画在新位置上，
/// 贴着任务栏的内容（总音量置底时）会跟着上下跳（展开分组、切换输出设备时实测约 50 px）。
pub fn fit_height<R: Runtime>(window: &WebviewWindow<R>, content: f64) -> WindowFit {
    try_fit_height(window, content).unwrap_or_else(|e| {
        eprintln!("[window] 调整高度失败：{e}");
        let anchor = state_of(window)
            .panel
            .lock()
            .map(|p| p.anchor)
            .unwrap_or_default();
        WindowFit { anchor }
    })
}

pub(super) fn try_fit_height<R: Runtime>(
    window: &WebviewWindow<R>,
    content: f64,
) -> tauri::Result<WindowFit> {
    let state = window.state::<WindowState>();
    let previous = state.panel.lock().map(|p| *p).unwrap_or_default();
    let unchanged = WindowFit {
        anchor: previous.anchor,
    };
    if !content.is_finite() || content <= 0.0 {
        return Ok(unchanged);
    }
    if let Ok(mut last) = state.content.lock() {
        *last = content;
    }
    // 按窗口将要显示在的显示器（托盘所在的那台）计算；隐藏着的窗口可能还留在另一台显示器上，
    // 那台的大小和缩放可能不同。
    let tray = state.last_tray.lock().ok().and_then(|t| *t);
    let monitor = match tray {
        Some(tray) => tray_monitor(window, tray)?,
        None => window.current_monitor()?.or(window.primary_monitor()?),
    };
    let Some(monitor) = monitor else {
        return Ok(unchanged);
    };
    let scale = monitor.scale_factor();
    let (screen, work_area) = monitor_rects(&monitor);
    let limits = height_limits(window);
    let panel_height = fitted_height(content, scale, screen.height, work_area.height, limits);
    let anchor = current_anchor(tray, &monitor);
    let fit = WindowFit { anchor };
    // 窗口固定为面板的最大高度。
    let height = fitted_height(
        f64::INFINITY,
        scale,
        screen.height,
        work_area.height,
        limits,
    );
    // `set_size` 设置的是内容区尺寸，而 `outer_size` 含边框。若用读回的外框宽度去设置，
    // 每次调整都会多出边框宽度，窗口越来越宽。因此宽度始终使用配置中的固定值。
    let width = (logical_width(window) * scale).round() as u32;
    let size = window.inner_size()?;
    let hwnd = window.hwnd()?.0 as isize;
    if let Ok(mut panel) = state.panel.lock() {
        *panel = Panel {
            anchor,
            height: panel_height,
        };
    }

    // 面板高度变化时应用行会移动，贴着主窗口的详情浮窗与应用行对不齐，收起它。
    // 从设置页“应用”列表打开的浮窗贴着设置窗口，不受影响。
    if panel_height != previous.height || size.height != height || size.width != width {
        crate::details::hide_if_anchored(window, MAIN);
    }

    // 窗口的可见区域。变高时立即扩大，页面里的面板随后才开始变高（见 `use-fit-window-height.ts`）；
    // 变矮时面板先在页面里收起，结束后再缩小，否则还没收起的部分会被裁掉。
    let same = previous.anchor == anchor;
    let shown = if same {
        previous.height.max(panel_height)
    } else {
        panel_height
    };
    let generation = state.resize.next();
    set_panel_region(
        hwnd,
        Panel {
            anchor,
            height: shown,
        },
        width,
        height,
    );
    if same && panel_height < previous.height {
        let window = window.clone();
        let panel = Panel {
            anchor,
            height: panel_height,
        };
        std::thread::spawn(move || {
            std::thread::sleep(animation::RESIZE.duration + REGION_SHRINK_SLACK);
            if window.state::<WindowState>().resize.is_current(generation) {
                set_panel_region(hwnd, panel, width, height);
            }
        });
    }

    // 滑入期间交给滑入动画：它每帧按最新尺寸重新贴近托盘，位置和尺寸一次设置。
    // 若在这里只改尺寸，窗口会以左上角为准向下伸出（新建窗口时列表稍后才加载，高度会变大），
    // 底边一直伸到屏幕底部，滑入结束后才跳回任务栏上方。
    if let Ok(mut enter_size) = state.enter_size.lock()
        && enter_size.is_some()
        && state.entering.load(Ordering::SeqCst)
    {
        let outer = window.outer_size()?;
        *enter_size = Some(PhysicalSize::new(
            width + outer.width.saturating_sub(size.width),
            height + outer.height.saturating_sub(size.height),
        ));
        return Ok(fit);
    }
    if size.height == height && size.width == width {
        return Ok(fit);
    }

    // 滑出动画进行中不打断：只调整尺寸，隐藏后由下次显示负责定位。
    let visible = window.is_visible()?
        && !state.hiding.load(Ordering::SeqCst)
        && !state.entering.load(Ordering::SeqCst);
    let inner = PhysicalSize::new(width, height);
    // 窗口大小只在第一次调整（从配置中的大小变为最大高度）、宽度或显示器变化时改变，
    // 一次设置到位，不做动画。
    match tray {
        Some(tray) if visible => {
            state.resize.next();
            resize_near_tray(window, tray, inner)?;
        }
        _ => window.set_size(inner)?,
    }
    Ok(fit)
}

/// 面板变矮时，页面里的收起动画结束后再缩小可见区域，多等这么久，确保动画已经结束。
const REGION_SHRINK_SLACK: Duration = Duration::from_millis(40);

/// 窗口中可见的部分：面板模式下为面板所在的一段，否则为整个窗口。`size` 为窗口外框尺寸。
pub(super) fn visible_part<R: Runtime, M: Manager<R>>(
    manager: &M,
    size: PhysicalSize<u32>,
) -> Visible {
    let (width, height) = (size.width as i32, size.height as i32);
    let panel = state_of(manager)
        .panel
        .lock()
        .map(|p| *p)
        .unwrap_or_default();
    let panel_height = (panel.height as i32).min(height);
    match panel.anchor {
        PanelAnchor::Fill => Visible::whole((width, height)),
        PanelAnchor::Bottom => Visible {
            top: height - panel_height,
            width,
            height: panel_height,
        },
        PanelAnchor::Top => Visible {
            top: 0,
            width,
            height: panel_height,
        },
    }
}

/// 设置中的最小、最大高度变化后，按上次的内容高度重新调整面板和窗口。
pub fn apply_height<R: Runtime>(window: &WebviewWindow<R>) {
    let content = state_of(window)
        .content
        .lock()
        .map(|c| *c)
        .unwrap_or_default();
    // 还没调整过（窗口刚创建）时由前端第一次报告高度负责。
    if content > 0.0 {
        fit_height(window, content);
    }
}

/// 按设置中的宽度调整窗口，高度不变，并保持贴近托盘。
pub fn apply_width<R: Runtime>(window: &WebviewWindow<R>) {
    if let Err(e) = try_apply_width(window) {
        eprintln!("[window] 调整宽度失败：{e}");
    }
}

pub(super) fn try_apply_width<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let inner = window.inner_size()?;
    let width = (logical_width(window) * window.scale_factor()?).round() as u32;
    if inner.width == width {
        return Ok(());
    }
    let state = window.state::<WindowState>();
    // 作废等待中的可见区域缩小，它按旧宽度设置区域。
    state.resize.next();
    // 面板模式下按新宽度重设可见区域。
    let panel = state.panel.lock().map(|p| *p).unwrap_or_default();
    if panel.anchor != PanelAnchor::Fill {
        set_panel_region(window.hwnd()?.0 as isize, panel, width, inner.height);
    }
    let tray = state.last_tray.lock().ok().and_then(|t| *t);
    let visible = window.is_visible()? && !state.hiding.load(Ordering::SeqCst);
    let new_inner = PhysicalSize::new(width, inner.height);
    if visible && let Some(tray) = tray {
        let outer = window.outer_size()?;
        let to_size = PhysicalSize::new(
            width + outer.width.saturating_sub(inner.width),
            outer.height,
        );
        if let Some(pos) = target_near_tray(window, tray, to_size)? {
            // 位置和尺寸一次设置，拖动滑块时窗口不会左右抖动。
            set_bounds(
                window.hwnd()?.0 as isize,
                pos.x,
                pos.y,
                to_size.width as i32,
                to_size.height as i32,
            );
            // 设置窗口跟着移动。用算出的位置，不读回：异步设置的位置读回可能还是旧值。
            crate::settings_window::follow(
                window,
                Some(Rect {
                    x: pos.x.into(),
                    y: pos.y.into(),
                    width: to_size.width.into(),
                    height: to_size.height.into(),
                }),
            );
            return Ok(());
        }
    }
    window.set_size(new_inner)
}

/// 把窗口内容区一次调整到 `inner`，同时移动窗口保持贴近托盘（窗口大小变化时）。
pub(super) fn resize_near_tray<R: Runtime>(
    window: &WebviewWindow<R>,
    tray: Rect,
    inner: PhysicalSize<u32>,
) -> tauri::Result<()> {
    let outer = window.outer_size()?;
    let current_inner = window.inner_size()?;
    let to_size = PhysicalSize::new(
        inner.width + outer.width.saturating_sub(current_inner.width),
        inner.height + outer.height.saturating_sub(current_inner.height),
    );
    let Some(pos) = target_near_tray(window, tray, to_size)? else {
        return window.set_size(inner);
    };
    set_bounds(
        window.hwnd()?.0 as isize,
        pos.x,
        pos.y,
        to_size.width as i32,
        to_size.height as i32,
    );
    Ok(())
}

/// 托盘图标所在的显示器，取不到时为主显示器。
pub(super) fn tray_monitor<R: Runtime>(
    window: &WebviewWindow<R>,
    tray: Rect,
) -> tauri::Result<Option<tauri::Monitor>> {
    Ok(window
        .monitor_from_point(tray.x + tray.width / 2.0, tray.y + tray.height / 2.0)?
        .or(window.primary_monitor()?))
}

/// 计算外框尺寸为 `size` 的窗口贴近托盘时的左上角位置；取不到显示器信息时返回 `None`。
pub(super) fn target_near_tray<R: Runtime>(
    window: &WebviewWindow<R>,
    tray: Rect,
    size: PhysicalSize<u32>,
) -> tauri::Result<Option<PhysicalPosition<i32>>> {
    let Some(monitor) = tray_monitor(window, tray)? else {
        return Ok(None);
    };
    let (screen, work_area) = monitor_rects(&monitor);
    let (x, y) = position_near_tray(
        tray,
        size.width.into(),
        size.height.into(),
        screen,
        work_area,
        monitor.scale_factor(),
    );
    Ok(Some(PhysicalPosition::new(
        x.round() as i32,
        y.round() as i32,
    )))
}

/// 主窗口的面板是否贴着窗口底边（任务栏在底部时）；还没调整过时为 `None`。
pub fn panel_at_bottom<R: Runtime>(window: &WebviewWindow<R>) -> Option<bool> {
    match state_of(window).panel.lock().ok()?.anchor {
        PanelAnchor::Bottom => Some(true),
        PanelAnchor::Top => Some(false),
        PanelAnchor::Fill => None,
    }
}

/// 主窗口最终所在的外框矩形（物理像素）：有托盘位置时按贴近托盘计算，不受滑入动画影响。
pub fn final_rect<R: Runtime>(window: &WebviewWindow<R>) -> Option<Rect> {
    let size = window.outer_size().ok()?;
    let tray = state_of(window).last_tray.lock().ok().and_then(|t| *t);
    let position = match tray {
        Some(tray) => target_near_tray(window, tray, size).ok().flatten(),
        None => None,
    }
    .or_else(|| window.outer_position().ok())?;
    Some(Rect {
        x: position.x.into(),
        y: position.y.into(),
        width: size.width.into(),
        height: size.height.into(),
    })
}
