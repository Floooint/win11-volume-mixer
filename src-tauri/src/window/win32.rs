//! 主窗口用到的 Win32 / WebView2 细节：关闭系统过渡动画、不画标题栏、可见区域、异步设置位置和尺寸等。

use tauri::{Runtime, WebviewWindow};

use super::geometry::{Edge, Rect};
use super::{Panel, PanelAnchor};

/// 开启了自动隐藏的任务栏所在的边和矩形（物理像素）；没有开启或取不到时为 `None`。
pub(super) fn autohide_taskbar() -> Option<(Edge, Rect)> {
    use windows::Win32::UI::Shell::{
        ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_GETSTATE, ABM_GETTASKBARPOS, ABS_AUTOHIDE, APPBARDATA,
        SHAppBarMessage,
    };
    let mut data = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        ..Default::default()
    };
    // SAFETY: `data` 是有效的 APPBARDATA，`cbSize` 已设置。
    let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut data) };
    if state as u32 & ABS_AUTOHIDE == 0 {
        return None;
    }
    // SAFETY: 同上。
    if unsafe { SHAppBarMessage(ABM_GETTASKBARPOS, &mut data) } == 0 {
        return None;
    }
    let edge = match data.uEdge {
        ABE_TOP => Edge::Top,
        ABE_LEFT => Edge::Left,
        ABE_RIGHT => Edge::Right,
        _ => Edge::Bottom,
    };
    let rc = data.rc;
    Some((
        edge,
        Rect {
            x: rc.left.into(),
            y: rc.top.into(),
            width: (rc.right - rc.left).into(),
            height: (rc.bottom - rc.top).into(),
        },
    ))
}

/// 关闭 Windows 自带的窗口显示 / 隐藏过渡动画（淡入淡出、缩放），
/// 否则它会叠加在自定义的滑入 / 滑出动画之后，出现“残影”。
pub(super) fn disable_system_transitions<R: Runtime>(window: &WebviewWindow<R>) {
    use windows::Win32::Graphics::Dwm::{DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute};
    use windows_core::BOOL;

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let disabled = BOOL::from(true);
    // SAFETY: hwnd 来自刚创建的窗口；传入 BOOL 的地址和大小符合该属性的要求。
    let result = unsafe {
        DwmSetWindowAttribute(
            windows::Win32::Foundation::HWND(hwnd.0),
            DWMWA_TRANSITIONS_FORCEDISABLED,
            (&raw const disabled).cast(),
            size_of::<BOOL>() as u32,
        )
    };
    if let Err(e) = result {
        eprintln!("[window] 关闭系统过渡动画失败：{e}");
    }
}

/// 不让系统在主窗口顶部画标题栏。无边框窗口仍带 `WS_CAPTION`（tao 靠 `WM_NCCALCSIZE` 去掉标题栏占的区域），
/// 激活状态改变（`WM_NCACTIVATE`，如打开、关闭设置窗口）时系统的默认处理会把标题栏画到窗口顶部。
/// 窗口里面板以外是透明的，可见区域包含面板以外的部分时（如面板变矮后、可见区域还没缩小的那一小段时间），
/// 标题栏就从那里露出来，收起再打开才消失。
/// `lParam` 为 -1 时系统不重绘非客户区；tao 处理这条消息时只看 `wParam`（窗口是否激活），不受影响。
pub(super) fn suppress_caption_paint<R: Runtime>(window: &WebviewWindow<R>) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::WM_NCACTIVATE;

    unsafe extern "system" fn proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        let lparam = if msg == WM_NCACTIVATE {
            LPARAM(-1)
        } else {
            lparam
        };
        // SAFETY: 原样转给下一个窗口过程，只改了 WM_NCACTIVATE 的 lParam。
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd.0 as isize;
    // 子类化只能在创建窗口的线程（主线程）上进行。
    let _ = window.run_on_main_thread(move || {
        // SAFETY: hwnd 来自存活的主窗口，在它所属的主线程上调用；窗口销毁时系统自动移除子类过程。
        let ok = unsafe { SetWindowSubclass(HWND(hwnd as *mut _), Some(proc), 1, 0) };
        if !ok.as_bool() {
            eprintln!("[window] 子类化主窗口失败");
        }
    });
}

/// 告诉 WebView2 页面是否可见。只隐藏窗口时 WebView2 不知道，页面仍按可见每帧渲染（动画、
/// 布局照常跑，后台一直占 CPU 和 GPU）；设为不可见后按后台页面处理，动画循环和渲染都暂停。
/// 与 `show` / `hide` 一样经事件循环按顺序执行，在 `show` 之前调用，第一帧就按可见渲染。
pub(super) fn set_webview_visible<R: Runtime>(window: &WebviewWindow<R>, visible: bool) {
    let _ = window.with_webview(move |webview| {
        if let Err(e) = unsafe { webview.controller().SetIsVisible(visible) } {
            eprintln!("[window] 无法设置 WebView2 可见性：{e}");
        }
    });
}

/// 把窗口的可见区域设为面板所在的矩形（窗口坐标，物理像素），区域以外不显示，鼠标点击穿透到下面的窗口。
/// 多留 1 px：页面里的面板高度按逻辑像素取整，换算后可能比这里多出不到 1 px，免得裁掉面板边框。
pub(super) fn set_panel_region(hwnd: isize, panel: Panel, width: u32, window_height: u32) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, HGDIOBJ, SetWindowRgn};
    let window_height = window_height as i32;
    let height = (panel.height as i32 + 1).min(window_height);
    let (top, bottom) = match panel.anchor {
        PanelAnchor::Top => (0, height),
        PanelAnchor::Bottom | PanelAnchor::Fill => (window_height - height, window_height),
    };
    // SAFETY: 区域交给系统后由系统管理；设置失败时由这里释放。hwnd 来自存活的主窗口，
    // 窗口销毁后调用只会失败。
    unsafe {
        let region = CreateRectRgn(0, top, width as i32, bottom);
        if region.is_invalid() {
            eprintln!("[window] 创建窗口区域失败");
            return;
        }
        if SetWindowRgn(HWND(hwnd as *mut _), Some(region), true) == 0 {
            eprintln!("[window] 设置窗口区域失败");
            let _ = DeleteObject(HGDIOBJ(region.0));
        }
    }
}

/// 同时设置窗口外框的位置和尺寸（物理像素）。异步投递给窗口所在线程，不等待它处理。
pub(super) fn set_bounds(hwnd: isize, x: i32, y: i32, width: i32, height: i32) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
    };
    // SAFETY: hwnd 来自存活的主窗口；窗口销毁后调用只会返回错误。
    let result = unsafe {
        SetWindowPos(
            HWND(hwnd as *mut _),
            None,
            x,
            y,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        )
    };
    if let Err(e) = result {
        eprintln!("[window] 调整窗口失败：{e}");
    }
}
