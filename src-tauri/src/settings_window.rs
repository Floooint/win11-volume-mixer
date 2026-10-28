//! 设置窗口：在主窗口旁边（左侧放不下时放右侧）单独打开设置页，调设置时能同时看到主界面。
//!
//! 打开期间两个窗口都置顶，点击其他地方也不会隐藏（见 `window::hide_on_blur`）；
//! 点设置窗口的关闭按钮、Alt+F4，或主窗口收起（托盘图标、快捷键）时关闭。
//! 关闭即销毁，平时不占内存。以主窗口配置为模板创建，与主窗口共用浏览器进程。
//!
//! 流程：[`open`] 创建窗口（初始隐藏）→ 前端首帧渲染后调用 [`ready`] → 后端定位并显示。
//! 主窗口宽度变化时 [`follow`] 跟着重新定位。
//! 设置中没有记下看过快速入门时，同一个窗口先显示快速入门（[`request_quickstart`]），在里面改的就是设置。

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WebviewWindowBuilder};

use crate::window::{MAIN, Rect};

pub const LABEL: &str = "settings";

/// 设置窗口内容区尺寸与离主窗口的间距（逻辑像素）。左侧目录约 148，右侧内容约 450。
const WIDTH: f64 = 600.0;
const HEIGHT: f64 = 640.0;
const GAP: f64 = 8.0;

/// 快捷键要求打开设置时主窗口还在创建中：等主窗口显示后再打开（见 `window::ready`）。
static REQUESTED: AtomicBool = AtomicBool::new(false);

/// 还没看过快速入门：下一次打开的设置窗口显示快速入门（见 [`request_quickstart`]）。
static QUICKSTART: AtomicBool = AtomicBool::new(false);

/// 当前的设置窗口是为快速入门打开的：关闭时记下已经看过（见 [`destroy`]）。
static SHOWING_QUICKSTART: AtomicBool = AtomicBool::new(false);

/// 正在创建设置窗口：`build` 返回前按标签查不到窗口，期间也算打开着，
/// 避免快速连点时建出两个窗口，或主窗口在此期间因失焦收起。
static CREATING: AtomicBool = AtomicBool::new(false);

pub fn is_open<R: Runtime, M: Manager<R>>(manager: &M) -> bool {
    CREATING.load(Ordering::SeqCst) || manager.get_webview_window(LABEL).is_some()
}

/// 记下“要打开设置窗口”，由 [`open_requested`] 在主窗口显示后打开。
pub fn request() {
    REQUESTED.store(true, Ordering::SeqCst);
}

/// 还没看过快速入门（`Settings::quickstart_done`）时启动调用：主窗口显示后，在它旁边打开显示快速入门的设置窗口。
pub fn request_quickstart() {
    QUICKSTART.store(true, Ordering::SeqCst);
    request();
}

/// 有待处理的打开请求、且主窗口已显示时打开设置窗口。
pub fn open_requested<R: Runtime>(app: &AppHandle<R>) {
    let main_visible = app
        .get_webview_window(MAIN)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if main_visible && REQUESTED.swap(false, Ordering::SeqCst) {
        open(app);
    }
}

/// 打开设置窗口；已打开时把焦点给它。不能在同步命令中调用（WebView 无法完成创建）。
pub fn open<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.set_focus();
        return;
    }
    if CREATING.swap(true, Ordering::SeqCst) {
        return;
    }
    // 打开期间主窗口始终置顶（“定住”模式下原本不置顶），关闭时按固定方式恢复。
    let main = app.get_webview_window(MAIN);
    if let Some(main) = &main {
        let _ = main.set_always_on_top(true);
    }
    let result = create(app);
    CREATING.store(false, Ordering::SeqCst);
    match result {
        Ok(()) => notify(app, true),
        Err(e) => {
            eprintln!("[settings] 创建设置窗口失败：{e}");
            if let Some(main) = &main {
                let _ = main.set_always_on_top(crate::window::pin_mode(app).always_on_top());
            }
        }
    }
}

/// 通知主界面设置窗口打开或关闭（图钉按钮的显示随之变化）。
fn notify<R: Runtime, M: Manager<R>>(manager: &M, open: bool) {
    use tauri_specta::Event;
    let event = crate::events::SettingsWindowEvent { open };
    if let Err(e) = event.emit(manager.app_handle()) {
        eprintln!("[settings] 推送设置窗口状态失败：{e}");
    }
}

/// 前端首帧渲染完成：定位并显示。创建期间主窗口已收起（如点了托盘图标）时不再显示，直接关闭。
pub fn ready<R: Runtime>(window: &WebviewWindow<R>) {
    let main_visible = window
        .get_webview_window(MAIN)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if !main_visible {
        destroy(window);
        return;
    }
    if let Err(e) = place(window, None) {
        eprintln!("[settings] 显示设置窗口失败：{e}");
    }
    let _ = window.set_focus();
}

/// 主窗口宽度变化后重新定位（设置页拖动宽度滑块时窗口跟着移动）。`main` 为主窗口的新外框，
/// 为 `None` 时按主窗口当前位置计算。
pub fn follow<R: Runtime, M: Manager<R>>(manager: &M, main: Option<Rect>) {
    if let Some(window) = manager
        .get_webview_window(LABEL)
        .filter(|w| w.is_visible().unwrap_or(false))
        && let Err(e) = place(&window, main)
    {
        eprintln!("[settings] 重新定位设置窗口失败：{e}");
    }
}

/// 关闭设置窗口（关闭按钮、Alt+F4），焦点交回主窗口，主窗口恢复失焦自动隐藏。
/// 可在任意线程调用。
pub fn close<R: Runtime, M: Manager<R>>(manager: &M) {
    let app = manager.app_handle().clone();
    let _ = manager.app_handle().run_on_main_thread(move || {
        destroy(&app);
        if let Some(main) = app
            .get_webview_window(MAIN)
            .filter(|w| w.is_visible().unwrap_or(false))
        {
            let _ = main.set_focus();
        }
    });
}

/// 销毁设置窗口并恢复主窗口的置顶方式。主窗口隐藏时调用，不移动焦点。
pub fn destroy<R: Runtime, M: Manager<R>>(manager: &M) {
    REQUESTED.store(false, Ordering::SeqCst);
    let Some(window) = manager.get_webview_window(LABEL) else {
        return;
    };
    // 设置页“应用”列表打开的详情浮窗随设置窗口一起收起。
    crate::details::hide_if_anchored(manager, LABEL);
    let _ = window.destroy();
    notify(manager, false);
    // 快速入门以任何方式结束（开始使用、跳过、关闭、主窗口收起）都记为已看过，之后启动不再显示。
    if SHOWING_QUICKSTART.swap(false, Ordering::SeqCst)
        && let Err(e) = manager
            .state::<crate::config::Config>()
            .update(|s| s.quickstart_done = true)
    {
        eprintln!("[settings] 记录已看过快速入门失败：{}", e.message);
    }
    if let Some(main) = manager.get_webview_window(MAIN) {
        let _ = main.set_always_on_top(crate::window::pin_mode(manager).always_on_top());
    }
    // 显示快速入门时主窗口一直不因失焦收起（见 `window::init`），关闭快速入门后恢复。
    // 还要在主界面询问开机自启时（旧版本升级上来）保持不收起，等回答后再恢复。
    if !manager
        .state::<crate::config::Config>()
        .read(|s| s.autostart_prompt)
    {
        crate::window::release_hold(manager);
    }
}

/// 以主窗口的配置为模板创建（初始隐藏）：同样无边框、Mica 背景、不在任务栏显示、置顶。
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
    config.title = crate::strings::t().common.settings.clone();
    config.width = WIDTH;
    config.height = HEIGHT;
    config.min_width = None;
    config.max_width = None;
    config.visible = false;
    config.always_on_top = true;
    // 前端据此先显示快速入门（见 src/App.tsx 的 `SettingsWindow`）。
    let quickstart = QUICKSTART.swap(false, Ordering::SeqCst);
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .additional_browser_args(&crate::window::browser_args_for(app))
        .theme(crate::window::theme_for(app))
        .initialization_script(format!("window.__QUICKSTART__ = {quickstart};"))
        .build()?;
    SHOWING_QUICKSTART.store(quickstart, Ordering::SeqCst);
    // 与主窗口相同的右键菜单（复制文字等）。
    let _ = window.with_webview(move |webview| {
        crate::context_menu::install(&webview.controller(), &webview.environment())
    });
    Ok(())
}

/// 按主窗口的最终位置（不受滑入动画影响）放到它旁边，并限制在工作区内。
fn place<R: Runtime>(window: &WebviewWindow<R>, main_rect: Option<Rect>) -> tauri::Result<()> {
    let Some(main) = window.get_webview_window(MAIN) else {
        return Ok(());
    };
    let Some(main_rect) = main_rect.or_else(|| crate::window::final_rect(&main)) else {
        return Ok(());
    };
    let center = (
        main_rect.x + main_rect.width / 2.0,
        main_rect.y + main_rect.height / 2.0,
    );
    let Some(monitor) = main
        .monitor_from_point(center.0, center.1)?
        .or(main.current_monitor()?)
    else {
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let work_area = Rect {
        x: area.position.x.into(),
        y: area.position.y.into(),
        width: area.size.width.into(),
        height: area.size.height.into(),
    };
    // 内容区高度不超过工作区；尺寸按内容区设置，外框比内容区多出边框。
    let height = (HEIGHT * scale).min(work_area.height);
    window.set_size(tauri::PhysicalSize::new(
        (WIDTH * scale).round() as u32,
        height.round() as u32,
    ))?;
    let outer = window.outer_size()?;
    let (x, y) = position_beside(
        main_rect,
        work_area,
        outer.width.into(),
        f64::from(outer.height).min(work_area.height),
        GAP * scale,
    );
    window.set_position(tauri::PhysicalPosition::new(
        x.round() as i32,
        y.round() as i32,
    ))?;
    window.show()
}

/// 设置窗口左上角位置（物理像素）：优先放在主窗口左侧，放不下时放右侧；
/// 主窗口在工作区下半部分（任务栏在底部）时底边对齐，否则顶边对齐；不超出工作区。
fn position_beside(main: Rect, work_area: Rect, width: f64, height: f64, gap: f64) -> (f64, f64) {
    let left = main.x - gap - width;
    let right = main.x + main.width + gap;
    let x = if left >= work_area.x {
        left
    } else if right + width <= work_area.x + work_area.width {
        right
    } else {
        // 两边都放不下（极窄的屏幕）：贴住工作区左边，与主窗口重叠。
        work_area.x
    };
    let lower_half = main.y + main.height / 2.0 > work_area.y + work_area.height / 2.0;
    let y = if lower_half {
        main.y + main.height - height
    } else {
        main.y
    };
    let y = y
        .min(work_area.y + work_area.height - height)
        .max(work_area.y);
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

    fn main_at(x: f64, y: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width: 340.0,
            height,
        }
    }

    #[test]
    fn 放在主窗口左侧并与底边对齐() {
        let main = main_at(1568.0, 600.0, 420.0);
        let (x, y) = position_beside(main, WORK, 560.0, 640.0, 8.0);
        assert_eq!(x, 1568.0 - 8.0 - 560.0);
        assert_eq!(y, 1020.0 - 640.0, "底边与主窗口底边对齐");
    }

    #[test]
    fn 左侧放不下时放右侧() {
        let (x, _) = position_beside(main_at(100.0, 600.0, 420.0), WORK, 560.0, 640.0, 8.0);
        assert_eq!(x, 100.0 + 340.0 + 8.0);
    }

    #[test]
    fn 任务栏在顶部时顶边对齐() {
        let main = main_at(1568.0, 12.0, 300.0);
        let (_, y) = position_beside(main, WORK, 560.0, 640.0, 8.0);
        assert_eq!(y, 12.0);
    }

    #[test]
    fn 主窗口很矮时不超出工作区顶部() {
        let main = main_at(1568.0, 900.0, 120.0);
        let (_, y) = position_beside(main, WORK, 560.0, 1100.0, 8.0);
        assert_eq!(y, 0.0);
    }
}
