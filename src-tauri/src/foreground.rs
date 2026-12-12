//! 前台窗口：所属进程（UWP 应用取它真正的进程，不取外壳 `ApplicationFrameHost.exe`），以及前台窗口
//! 换了时通知音频线程（后台静音用）。
//!
//! 用 `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` 接收通知，不轮询；`WINEVENT_SKIPOWNPROCESS` 让本程序的
//! 窗口（主窗口、设置窗口）到前台时不通知，各应用保持原来的前台 / 后台状态，打开主窗口调它的音量时
//! 不会先被静音。桌面、任务栏等系统界面到前台时也不通知；前台应用的窗口最小化时通知“没有前台应用”。

use std::collections::HashSet;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicIsize, Ordering};

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows::Win32::UI::WindowsAndMessaging::{
    EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZESTART, EnumChildWindows, EnumWindows,
    GetClassNameW, GetForegroundWindow, GetShellWindow, GetWindowThreadProcessId, IsWindowVisible,
    WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
};
use windows_core::BOOL;

use crate::audio::{AudioService, Command};

/// UWP 应用的外壳窗口，真正的应用窗口是它的子窗口 `UWP_CORE_CLASS`。
const UWP_FRAME_CLASS: &str = "ApplicationFrameWindow";
const UWP_CORE_CLASS: &str = "Windows.UI.Core.CoreWindow";

/// 桌面、任务栏、开始菜单、搜索、通知中心、Alt+Tab 等系统界面的窗口类。顶层的 `CoreWindow` 是开始菜单
/// 这类系统弹出界面，普通 UWP 应用的顶层窗口是 `UWP_FRAME_CLASS`。
const SHELL_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "XamlExplorerHostIslandWindow",
    "MultitaskingViewFrame",
    "ForegroundStaging",
    UWP_CORE_CLASS,
];

static APP: OnceLock<AppHandle> = OnceLock::new();
/// 最近一个到前台的应用窗口，它最小化时算作没有应用在前台。
static LAST_WINDOW: AtomicIsize = AtomicIsize::new(0);

/// 前台窗口所属的进程。没有前台窗口（如切换桌面的瞬间）时为 `None`。
pub fn foreground_pid() -> Option<u32> {
    // SAFETY: 只读取前台窗口的句柄。
    let hwnd = unsafe { GetForegroundWindow() };
    window_pid(hwnd)
}

/// 窗口所属的进程，UWP 外壳窗口取里面应用窗口的进程（EarTrumpet 的做法）。
fn window_pid(hwnd: HWND) -> Option<u32> {
    if hwnd.is_invalid() {
        return None;
    }
    if class_name(hwnd) == UWP_FRAME_CLASS
        && let Some(pid) = uwp_core_pid(hwnd)
    {
        return Some(pid);
    }
    let mut pid = 0;
    // SAFETY: 只读取窗口所属的进程；窗口刚好销毁时 pid 为 0。
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (pid != 0).then_some(pid)
}

/// 窗口的类名；窗口已销毁时为空。
pub fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    // SAFETY: 缓冲区在调用期间有效，长度由切片给出。
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..len.max(0) as usize])
}

/// UWP 外壳窗口里应用窗口的进程。应用刚启动或刚从最小化恢复时，应用窗口可能还没放进外壳，找不到。
fn uwp_core_pid(frame: HWND) -> Option<u32> {
    unsafe extern "system" fn find(hwnd: HWND, found: LPARAM) -> BOOL {
        if class_name(hwnd) != UWP_CORE_CLASS {
            return true.into();
        }
        let mut pid = 0;
        // SAFETY: `found` 指向 `uwp_core_pid` 栈上的变量，枚举期间有效。
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            *(found.0 as *mut u32) = pid;
        }
        false.into()
    }
    let mut pid = 0u32;
    // SAFETY: 回调只在枚举期间写 `pid`。找到后回调返回 false 停止枚举，这时函数返回错误，不用管。
    let _ = unsafe {
        EnumChildWindows(
            Some(frame),
            Some(find),
            LPARAM(&mut pid as *mut u32 as isize),
        )
    };
    (pid != 0).then_some(pid)
}

/// 桌面和任务栏所在的进程（资源管理器）。
pub fn shell_pid() -> Option<u32> {
    // SAFETY: 只读取桌面窗口的句柄。
    window_pid(unsafe { GetShellWindow() })
}

/// 有可见顶层窗口的进程，后台静音据此区分“前台应用的子进程”和“从前台应用打开的另一个程序”。
pub fn pids_with_windows() -> HashSet<u32> {
    unsafe extern "system" fn collect(hwnd: HWND, pids: LPARAM) -> BOOL {
        // SAFETY: `pids` 指向 `pids_with_windows` 栈上的集合，枚举期间有效。
        unsafe {
            if IsWindowVisible(hwnd).as_bool() {
                let mut pid = 0;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                (*(pids.0 as *mut HashSet<u32>)).insert(pid);
            }
        }
        true.into()
    }
    let mut pids = HashSet::new();
    // SAFETY: 同上，回调只在枚举期间使用集合。
    let _ = unsafe {
        EnumWindows(
            Some(collect),
            LPARAM(&mut pids as *mut HashSet<u32> as isize),
        )
    };
    pids
}

/// 开始接收前台窗口变化，程序运行期间一直接收（只在切换窗口时触发，开销很小；后台静音没开时音频线程
/// 只记下进程）。必须在有消息循环的主线程上调用。
pub fn watch(app: &AppHandle) {
    unsafe extern "system" fn on_event(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        let Some(app) = APP.get() else {
            return;
        };
        let pid = if event == EVENT_SYSTEM_MINIMIZESTART {
            // 前台应用的窗口最小化：没有应用在前台，直到下一个应用窗口到前台。
            if hwnd.0 as isize != LAST_WINDOW.load(Ordering::Relaxed) {
                return;
            }
            None
        } else if SHELL_CLASSES.contains(&class_name(hwnd).as_str()) {
            // 点桌面、任务栏、开始菜单不算切走，上一个应用仍在前台。
            return;
        } else {
            let Some(pid) = window_pid(hwnd) else {
                return;
            };
            LAST_WINDOW.store(hwnd.0 as isize, Ordering::Relaxed);
            Some(pid)
        };
        app.state::<AudioService>()
            .post(|_| Command::SetForeground(pid));
    }
    if APP.set(app.clone()).is_err() {
        return;
    }
    // SAFETY: 只读取前台窗口的句柄。
    LAST_WINDOW.store(
        unsafe { GetForegroundWindow() }.0 as isize,
        Ordering::Relaxed,
    );
    for event in [EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZESTART] {
        // SAFETY: 回调是普通函数，进程退出前不卸载（钩子随线程结束自动释放）。
        let hook = unsafe {
            SetWinEventHook(
                event,
                event,
                None,
                Some(on_event),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if hook.is_invalid() {
            eprintln!("[foreground] 无法接收前台窗口变化（事件 {event:#x}），后台静音不会生效");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 桌面所在进程有可见窗口() {
        let shell = shell_pid().expect("找不到桌面窗口");
        assert!(pids_with_windows().contains(&shell));
    }
}
