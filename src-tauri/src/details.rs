//! 应用详情浮窗：点击应用行后在所在窗口旁（优先左侧）显示应用名、进程名、路径等。
//! 应用行在主窗口或设置窗口（“应用”列表）中，浮窗贴着该窗口显示。
//! 再次点击同一应用、点击窗口其他位置、窗口失去焦点或关闭时消失。
//!
//! 单独的无边框小窗口（Mica 背景），带 `WS_EX_NOACTIVATE`，显示时不抢焦点。
//! 点击浮窗时 WebView2 仍会激活它，主窗口和浮窗之间切换焦点不算失焦（见 `window::handle_event`）。
//! 首次需要时才创建，主窗口隐藏时销毁，平时不占内存。
//!
//! 流程：主窗口前端调用 [`toggle`] 记下要显示的内容和应用行的位置 → 浮窗前端渲染后
//! 调用 [`ready`] 报告内容高度 → 后端据此定位并显示。内容更新通过 [`AppDetailsEvent`] 推送。
//!
//! 浮窗中的文字可以选择、右键或 Ctrl+C 复制，路径可点击打开所在文件夹。

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WebviewWindowBuilder};
use tauri_specta::Event;

use crate::audio::AppAudio;
use crate::window::{MAIN, Rect};

pub const LABEL: &str = "details";

/// 浮窗宽度与离主窗口的间距（逻辑像素）。
const WIDTH: f64 = 300.0;
const GAP: f64 = 8.0;

/// 浮窗显示的内容。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppDetails {
    pub app: AppAudio,
    /// 用户起的名称。
    pub alias: Option<String>,
    /// 应用没在运行（设置页“应用”列表中的记录）时为 `false`，`app` 中的音量只是占位，不记录音量。
    pub running: bool,
    /// 没在运行时，最近一次出现或退出的时间（自 1970 年起的毫秒数）；不知道时为 `None`。
    pub last_seen: Option<f64>,
}

/// 要显示的内容变化时推送给浮窗。用带字段名的结构体：单字段元组结构体时，
/// tauri-specta 为 `last_seen` 生成的转换代码按数组取值，无法通过类型检查。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "details://show")]
pub struct AppDetailsEvent {
    pub details: AppDetails,
}

/// 当前的显示请求。
struct Request {
    details: AppDetails,
    /// 浮窗贴着显示的窗口：主窗口，或设置窗口（“应用”列表）。
    anchor: String,
    /// 应用行的上边缘，相对 `anchor` 窗口的内容区（逻辑像素）。
    anchor_top: f64,
}

#[derive(Default)]
pub struct DetailsState {
    request: Mutex<Option<Request>>,
}

/// 点击应用行：浮窗正在同一窗口旁显示这个应用时隐藏，否则显示它的详情。
/// `anchor` 为应用行所在的窗口，`anchor_top` 为应用行的上边缘，相对该窗口内容区（逻辑像素）。
pub fn toggle<R: Runtime>(app: &AppHandle<R>, anchor: &str, details: AppDetails, anchor_top: f64) {
    let showing = app.state::<DetailsState>().request.lock().is_ok_and(|r| {
        r.as_ref()
            .is_some_and(|r| r.anchor == anchor && r.details.app.app_id == details.app.app_id)
    });
    if showing {
        hide(app);
    } else {
        show(app, anchor, details, anchor_top);
    }
}

fn show<R: Runtime>(app: &AppHandle<R>, anchor: &str, details: AppDetails, anchor_top: f64) {
    let state = app.state::<DetailsState>();
    if let Ok(mut request) = state.request.lock() {
        *request = Some(Request {
            details: details.clone(),
            anchor: anchor.into(),
            anchor_top,
        });
    }
    match app.get_webview_window(LABEL) {
        // 已有浮窗：推送新内容，浮窗重新渲染后调用 `ready`。
        Some(_) => {
            if let Err(e) = (AppDetailsEvent { details }).emit_to(app, LABEL) {
                eprintln!("[details] 推送详情失败：{e}");
            }
        }
        None => {
            if let Err(e) = create(app) {
                eprintln!("[details] 创建浮窗失败：{e}");
            }
        }
    }
}

/// 浮窗前端首次加载时读取要显示的内容。
pub fn current<R: Runtime>(app: &AppHandle<R>) -> Option<AppDetails> {
    let state = app.state::<DetailsState>();
    let request = state.request.lock().ok()?;
    request.as_ref().map(|r| r.details.clone())
}

/// 浮窗渲染完成，`content_height` 为内容高度（逻辑像素）。此时定位并显示（不激活）。
pub fn ready<R: Runtime>(window: &WebviewWindow<R>, content_height: f64) {
    let (anchor, anchor_top) = {
        let state = window.state::<DetailsState>();
        let Ok(request) = state.request.lock() else {
            return;
        };
        // 渲染期间已经取消（再次点击、点到别处、失焦等）时不显示。
        let Some(request) = request.as_ref() else {
            return;
        };
        (request.anchor.clone(), request.anchor_top)
    };
    let Some(anchor) = window.get_webview_window(&anchor) else {
        return;
    };
    if let Err(e) = place(window, &anchor, anchor_top, content_height) {
        eprintln!("[details] 显示浮窗失败：{e}");
    }
}

/// 隐藏浮窗（再次点击同一应用、点击其他位置、列表滚动、主窗口高度变化或失焦）。
/// 可在任意线程调用：窗口操作转到主线程执行，保证先交还焦点再隐藏。
pub fn hide<R: Runtime, M: Manager<R>>(manager: &M) {
    let state = manager.state::<DetailsState>();
    let anchor = state
        .request
        .lock()
        .ok()
        .and_then(|mut r| r.take())
        .map_or_else(|| MAIN.to_string(), |r| r.anchor);
    let app = manager.app_handle().clone();
    let _ = manager.app_handle().run_on_main_thread(move || {
        // 渲染期间已重新请求显示（如立即点击了另一个应用），不隐藏。
        let requested = app
            .state::<DetailsState>()
            .request
            .lock()
            .is_ok_and(|r| r.is_some());
        let Some(window) = app.get_webview_window(LABEL).filter(|_| !requested) else {
            return;
        };
        // 浮窗有焦点时（点击过浮窗）先把焦点交回所贴的窗口，否则隐藏后系统会激活别的程序，主窗口随之失焦隐藏。
        if window.is_focused().unwrap_or(false)
            && let Some(anchor) = app
                .get_webview_window(&anchor)
                .or_else(|| app.get_webview_window(MAIN))
        {
            let _ = anchor.set_focus();
        }
        hide_window(&window);
    });
}

/// 浮窗贴着 `anchor` 窗口显示时隐藏（该窗口关闭、主窗口面板高度变化时调用）。
pub fn hide_if_anchored<R: Runtime, M: Manager<R>>(manager: &M, anchor: &str) {
    let anchored = manager
        .state::<DetailsState>()
        .request
        .lock()
        .is_ok_and(|r| r.as_ref().is_some_and(|r| r.anchor == anchor));
    if anchored {
        hide(manager);
    }
}

/// 隐藏浮窗。浮窗由 `SetWindowPos` 直接显示（见 [`place`]），Tauri 记录的可见状态一直是隐藏，
/// 调用 `WebviewWindow::hide` 会被当作无需处理，所以同样直接调用 Win32。
fn hide_window<R: Runtime>(window: &WebviewWindow<R>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    // SAFETY: hwnd 来自存活的浮窗，只改变可见性。
    unsafe {
        let _ = ShowWindow(HWND(hwnd.0), SW_HIDE);
    }
}

/// 主窗口隐藏时销毁浮窗，释放它的网页进程内存。
pub fn destroy<R: Runtime, M: Manager<R>>(manager: &M) {
    let state = manager.state::<DetailsState>();
    if let Ok(mut request) = state.request.lock() {
        *request = None;
    }
    if let Some(window) = manager.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

/// 以主窗口的配置为模板创建浮窗（初始隐藏）：无边框、Mica 背景（主窗口创建时去掉了 Mica，这里保留）、不在任务栏显示。
/// WebView2 启动参数必须与主窗口一致，否则两者无法共用浏览器进程，创建会失败。
fn create<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .expect("tauri.conf.json 中缺少主窗口配置")
        .clone();
    config.label = LABEL.into();
    config.title = crate::strings::t().windows.details_title.clone();
    config.width = WIDTH;
    config.height = 160.0;
    config.min_width = None;
    config.max_width = None;
    config.visible = false;
    config.focus = false;
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .additional_browser_args(&crate::window::browser_args_for(app))
        .theme(crate::window::theme_for(app))
        .build()?;
    set_no_activate(&window);
    // 与主窗口相同的右键菜单：复制文字、复制路径等。
    let _ = window.with_webview(move |webview| {
        crate::context_menu::install(&webview.controller(), &webview.environment())
    });
    Ok(())
}

/// 点击或显示时都不成为前台窗口，主窗口保持焦点；也不出现在 Alt+Tab 中。
fn set_no_activate<R: Runtime>(window: &WebviewWindow<R>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(hwnd.0);
    // SAFETY: hwnd 来自刚创建的窗口，只追加扩展样式位。
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            style | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize,
        );
    }
}

/// 按主窗口位置计算浮窗位置，调整尺寸并在不激活的情况下显示。
fn place<R: Runtime>(
    window: &WebviewWindow<R>,
    main: &WebviewWindow<R>,
    anchor_top: f64,
    content_height: f64,
) -> tauri::Result<()> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
    };

    let scale = main.scale_factor()?;
    let position = main.outer_position()?;
    let size = main.outer_size()?;
    let main_rect = Rect {
        x: position.x.into(),
        y: position.y.into(),
        width: size.width.into(),
        height: size.height.into(),
    };
    let Some(monitor) = main.current_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area();
    let work_area = Rect {
        x: area.position.x.into(),
        y: area.position.y.into(),
        width: area.size.width.into(),
        height: area.size.height.into(),
    };
    // 尺寸按内容区设置（与主窗口一致）：`SetWindowPos` 设置的是含边框的外框，内容区会略小，出现滚动条。
    window.set_size(tauri::LogicalSize::new(WIDTH, content_height))?;
    let outer = window.outer_size()?;
    let width = outer.width.into();
    let height = outer.height.into();
    let (x, y) = position_beside(
        main_rect,
        work_area,
        width,
        height,
        anchor_top * scale,
        GAP * scale,
    );

    let hwnd = HWND(window.hwnd()?.0);
    // SAFETY: hwnd 来自存活的浮窗。设置位置并显示，不激活窗口。
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            x.round() as i32,
            y.round() as i32,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    }
    .map_err(|e| tauri::Error::Anyhow(e.into()))
}

/// 浮窗左上角位置（物理像素）：优先放在主窗口左侧，放不下时放在右侧；
/// 上边缘与应用行对齐，并限制在工作区内。
fn position_beside(
    main: Rect,
    work_area: Rect,
    width: f64,
    height: f64,
    anchor_top: f64,
    gap: f64,
) -> (f64, f64) {
    let left = main.x - gap - width;
    let x = if left >= work_area.x {
        left
    } else {
        (main.x + main.width + gap).min(work_area.x + work_area.width - width)
    };
    let bottom = work_area.y + work_area.height - height;
    let y = (main.y + anchor_top).min(bottom).max(work_area.y);
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: Rect = Rect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1032.0,
    };

    fn main_at(x: f64) -> Rect {
        Rect {
            x,
            y: 400.0,
            width: 340.0,
            height: 600.0,
        }
    }

    #[test]
    fn 优先显示在主窗口左侧并与应用行对齐() {
        let (x, y) = position_beside(main_at(1568.0), WORK, 300.0, 200.0, 120.0, 8.0);
        assert_eq!(x, 1568.0 - 8.0 - 300.0);
        assert_eq!(y, 520.0);
    }

    #[test]
    fn 左侧放不下时显示在右侧() {
        let (x, _) = position_beside(main_at(100.0), WORK, 300.0, 200.0, 0.0, 8.0);
        assert_eq!(x, 100.0 + 340.0 + 8.0);
    }

    #[test]
    fn 不超出工作区底部和顶部() {
        let (_, y) = position_beside(main_at(1568.0), WORK, 300.0, 200.0, 580.0, 8.0);
        assert_eq!(y, 1032.0 - 200.0, "应用行靠近底部时浮窗向上移");
        let (_, y) = position_beside(main_at(1568.0), WORK, 300.0, 2000.0, 0.0, 8.0);
        assert_eq!(y, 0.0, "浮窗比工作区还高时贴住顶部");
    }
}
