//! 全局快捷键：打开 / 收起窗口、打开设置页、切换到下一个常用输出设备、增减系统音量、切换静音、
//! 切换麦克风静音。
//!
//! 直接用 `RegisterHotKey`，由主线程上的消息专用窗口接收 `WM_HOTKEY`（与 `tray/wheel.rs` 相同的做法），
//! 不引入插件。快捷键保存在设置中（格式如 `Ctrl+Alt+V`），保存设置后重新注册；
//! 注册失败（多为已被其他程序占用）的记下原因，设置页显示在对应一行下方。
//! 设置页录入快捷键期间暂停注册，否则按下已注册的组合时页面收不到按键。

use std::cell::RefCell;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN, RegisterHotKey,
    UnregisterHotKey,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, HWND_MESSAGE, RegisterClassW, WINDOW_EX_STYLE, WINDOW_STYLE,
    WM_HOTKEY, WNDCLASSW,
};
use windows_core::w;

use crate::audio::{AudioService, Command, OutputDevice, OutputRole};
use crate::config::{Config, OutputRow, Settings};

/// 快捷键对应的操作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutAction {
    ToggleWindow,
    OpenSettings,
    NextOutput,
    VolumeUp,
    VolumeDown,
    ToggleMute,
    ToggleMic,
}

impl ShortcutAction {
    const ALL: [Self; 7] = [
        Self::ToggleWindow,
        Self::OpenSettings,
        Self::NextOutput,
        Self::VolumeUp,
        Self::VolumeDown,
        Self::ToggleMute,
        Self::ToggleMic,
    ];

    /// 按住不放时连续触发。
    fn repeats(self) -> bool {
        matches!(self, Self::VolumeUp | Self::VolumeDown)
    }

    /// 注册时的标识（`RegisterHotKey` 的 id）。
    fn id(self) -> i32 {
        self as i32 + 1
    }

    fn from_id(id: i32) -> Option<Self> {
        Self::ALL.into_iter().find(|a| a.id() == id)
    }

    /// 设置中的快捷键；“切换常用设备”只在“显示输出设备”选“常用设备”且有常用设备时注册。
    fn shortcut(self, settings: &Settings) -> Option<&str> {
        match self {
            Self::ToggleWindow => settings.shortcut_toggle_window.as_deref(),
            Self::OpenSettings => settings.shortcut_open_settings.as_deref(),
            Self::NextOutput => (settings.output_row == OutputRow::Favorites
                && !settings.favorite_outputs.is_empty())
            .then_some(settings.shortcut_next_output.as_deref())
            .flatten(),
            Self::VolumeUp => settings.shortcut_volume_up.as_deref(),
            Self::VolumeDown => settings.shortcut_volume_down.as_deref(),
            Self::ToggleMute => settings.shortcut_toggle_mute.as_deref(),
            Self::ToggleMic => settings.shortcut_toggle_mic.as_deref(),
        }
    }
}

/// 某个快捷键没能注册的原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutError {
    pub action: ShortcutAction,
    pub message: String,
}

/// 最近一次注册的结果，命令可在任意线程读取。
static ERRORS: Mutex<Vec<ShortcutError>> = Mutex::new(Vec::new());
/// 设置页正在录入快捷键。
static PAUSED: AtomicBool = AtomicBool::new(false);

struct Listener {
    hwnd: HWND,
    app: AppHandle,
    /// 已注册的操作。
    registered: Vec<ShortcutAction>,
}

thread_local! {
    static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) };
}

/// 按设置重新注册所有快捷键。可在任意线程调用，注册在主线程上进行
/// （在主线程上调用时立即执行，返回时 `errors` 已更新）。
pub fn apply(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || apply_now(&handle));
}

/// 设置页开始 / 结束录入快捷键。暂停期间注销全部快捷键，结束后按设置重新注册。
pub fn set_paused(app: &AppHandle, paused: bool) {
    PAUSED.store(paused, Ordering::SeqCst);
    apply(app);
}

/// 设置窗口销毁时调用：录入途中窗口被直接销毁，前端来不及结束暂停，在这里恢复。
/// 可在任意线程调用。
pub fn resume<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if !PAUSED.swap(false, Ordering::SeqCst) {
        return;
    }
    let _ = app.run_on_main_thread(|| {
        let app = LISTENER.with_borrow(|listener| listener.as_ref().map(|l| l.app.clone()));
        if let Some(app) = app {
            apply_now(&app);
        }
    });
}

pub fn errors() -> Vec<ShortcutError> {
    ERRORS.lock().map(|e| e.clone()).unwrap_or_default()
}

fn apply_now(app: &AppHandle) {
    let settings = app.state::<Config>().get();
    let mut errors = Vec::new();
    LISTENER.with_borrow_mut(|listener| {
        if listener.is_none() {
            match create_window() {
                Ok(hwnd) => {
                    *listener = Some(Listener {
                        hwnd,
                        app: app.clone(),
                        registered: Vec::new(),
                    })
                }
                Err(e) => {
                    eprintln!("[shortcuts] 无法创建快捷键接收窗口：{e}");
                    return;
                }
            }
        }
        let Some(listener) = listener else {
            return;
        };
        for action in listener.registered.drain(..) {
            // SAFETY: 注销本窗口之前注册的快捷键。
            let _ = unsafe { UnregisterHotKey(Some(listener.hwnd), action.id()) };
        }
        if PAUSED.load(Ordering::SeqCst) {
            return;
        }
        for action in ShortcutAction::ALL {
            let Some(text) = action.shortcut(&settings) else {
                continue;
            };
            let Some((modifiers, vk)) = parse(text) else {
                errors.push(ShortcutError {
                    action,
                    message: crate::strings::t().errors.shortcut_invalid.clone(),
                });
                continue;
            };
            // MOD_NOREPEAT：按住不放时只触发一次。增减音量按住时连续调节，与音量键一样。
            let repeat = if action.repeats() {
                HOT_KEY_MODIFIERS(0)
            } else {
                MOD_NOREPEAT
            };
            // SAFETY: hwnd 为本线程创建的消息窗口。
            match unsafe {
                RegisterHotKey(Some(listener.hwnd), action.id(), modifiers | repeat, vk)
            } {
                Ok(()) => listener.registered.push(action),
                Err(e) => {
                    eprintln!("[shortcuts] 注册 {text} 失败：{e}");
                    errors.push(ShortcutError {
                        action,
                        message: crate::strings::t().errors.shortcut_taken.clone(),
                    });
                }
            }
        }
    });
    if let Ok(mut current) = ERRORS.lock() {
        *current = errors;
    }
}

/// 解析 `Ctrl+Alt+V` 这样的快捷键：修饰键（Ctrl / Alt / Shift / Win）加一个按键。
fn parse(text: &str) -> Option<(HOT_KEY_MODIFIERS, u32)> {
    let mut modifiers = HOT_KEY_MODIFIERS(0);
    let mut key = None;
    for part in text.split('+').map(str::trim) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => modifiers |= MOD_CONTROL,
            "alt" => modifiers |= MOD_ALT,
            "shift" => modifiers |= MOD_SHIFT,
            "win" | "super" => modifiers |= MOD_WIN,
            _ if key.is_none() => key = Some(virtual_key(part)?),
            // 不止一个普通按键。
            _ => return None,
        }
    }
    Some((modifiers, key?))
}

/// 按键名称对应的虚拟键码。名称与设置页录入时生成的一致。
fn virtual_key(name: &str) -> Option<u32> {
    let upper = name.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() == 1 && (bytes[0].is_ascii_uppercase() || bytes[0].is_ascii_digit()) {
        // A–Z、0–9 的虚拟键码与 ASCII 码相同。
        return Some(u32::from(bytes[0]));
    }
    if let Some(n) = upper.strip_prefix('F').and_then(|n| n.parse::<u32>().ok())
        && (1..=24).contains(&n)
    {
        return Some(0x70 + n - 1);
    }
    if let Some(n) = upper
        .strip_prefix("NUM")
        .and_then(|n| n.parse::<u32>().ok())
        && n <= 9
    {
        return Some(0x60 + n);
    }
    Some(match upper.as_str() {
        "SPACE" => 0x20,
        "PAGEUP" => 0x21,
        "PAGEDOWN" => 0x22,
        "END" => 0x23,
        "HOME" => 0x24,
        "LEFT" => 0x25,
        "UP" => 0x26,
        "RIGHT" => 0x27,
        "DOWN" => 0x28,
        "INSERT" => 0x2D,
        "DELETE" => 0x2E,
        // 主键盘的 = 和 -（VK_OEM_PLUS / VK_OEM_MINUS），小键盘的 + 和 -（VK_ADD / VK_SUBTRACT）。
        "=" => 0xBB,
        "-" => 0xBD,
        "NUMADD" => 0x6B,
        "NUMSUB" => 0x6D,
        _ => return None,
    })
}

/// 在常用设备中按顺序找下一个（跳过未连接的）；当前设备不在常用设备中时取第一个。
/// 没有已连接的常用设备时为 `None`。
fn next_favorite<'a>(favorites: &'a [String], outputs: &[OutputDevice]) -> Option<&'a str> {
    let connected: Vec<&str> = favorites
        .iter()
        .map(String::as_str)
        .filter(|id| outputs.iter().any(|o| o.id == *id))
        .collect();
    let current = outputs.iter().find(|o| o.is_default).map(|o| o.id.as_str());
    let next = match current.and_then(|c| connected.iter().position(|id| *id == c)) {
        Some(i) => connected[(i + 1) % connected.len()],
        None => *connected.first()?,
    };
    Some(next)
}

fn run(app: &AppHandle, action: ShortcutAction) {
    match action {
        ShortcutAction::ToggleWindow => crate::window::toggle_visible(app, crate::tray::rect(app)),
        ShortcutAction::OpenSettings => crate::window::open_settings(app, crate::tray::rect(app)),
        ShortcutAction::VolumeUp => crate::tray::adjust_master(app, 1, true),
        ShortcutAction::VolumeDown => crate::tray::adjust_master(app, -1, true),
        ShortcutAction::ToggleMute => crate::tray::toggle_mute(app),
        ShortcutAction::ToggleMic => crate::tray::toggle_mic(app, true),
        ShortcutAction::NextOutput => {
            let favorites: Vec<String> = app
                .state::<Config>()
                .read(|s| s.favorite_outputs.iter().map(|o| o.id.clone()).collect());
            let outputs = crate::tray::outputs(app);
            let Some(next) = next_favorite(&favorites, &outputs) else {
                return;
            };
            // 与点击常用设备按钮一样：已同时用于播放和通话时不重新设置。
            if outputs
                .iter()
                .any(|o| o.id == next && o.is_default && o.is_communications)
            {
                return;
            }
            let id = next.to_string();
            app.state::<AudioService>()
                .post(|reply| Command::SetDefaultOutput(id, OutputRole::All, reply));
        }
    }
}

fn create_window() -> windows_core::Result<HWND> {
    let class = w!("Win11VolumeMixerHotkeys");
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: instance,
            lpszClassName: class,
            ..Default::default()
        };
        // 只在首次创建时注册一次，失败说明类已存在，交给 CreateWindowExW 判断。
        RegisterClassW(&wc);
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            None,
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(instance),
            None,
        )
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_HOTKEY
        && let Some(action) = ShortcutAction::from_id(wparam.0 as i32)
    {
        let app = LISTENER
            .try_with(|l| {
                l.try_borrow()
                    .ok()
                    .and_then(|l| l.as_ref().map(|l| l.app.clone()))
            })
            .ok()
            .flatten();
        if let Some(app) = app {
            // 窗口过程内不能直接创建 WebView（见 `tray/wheel.rs`），先转到异步任务，再投递回事件循环。
            tauri::async_runtime::spawn(async move {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || run(&handle, action));
            });
        }
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::OutputKind;

    #[test]
    fn 解析修饰键和按键() {
        assert_eq!(parse("Ctrl+Alt+V"), Some((MOD_CONTROL | MOD_ALT, 0x56)));
        assert_eq!(parse("Win+Shift+F12"), Some((MOD_WIN | MOD_SHIFT, 0x7B)));
        assert_eq!(parse("Ctrl + 1"), Some((MOD_CONTROL, 0x31)));
        assert_eq!(parse("Alt+Space"), Some((MOD_ALT, 0x20)));
        assert_eq!(parse("Ctrl+Num5"), Some((MOD_CONTROL, 0x65)));
        assert_eq!(parse("F9"), Some((HOT_KEY_MODIFIERS(0), 0x78)));
        // 音量快捷键常用的 = / - 和小键盘的 + / -；“=”不会被当成分隔符。
        assert_eq!(parse("Ctrl+Alt+="), Some((MOD_CONTROL | MOD_ALT, 0xBB)));
        assert_eq!(parse("Ctrl+Alt+-"), Some((MOD_CONTROL | MOD_ALT, 0xBD)));
        assert_eq!(parse("Ctrl+NumAdd"), Some((MOD_CONTROL, 0x6B)));
        assert_eq!(parse("Ctrl+NumSub"), Some((MOD_CONTROL, 0x6D)));
    }

    #[test]
    fn 无法识别的快捷键() {
        assert_eq!(parse("Ctrl+Alt"), None, "没有普通按键");
        assert_eq!(parse("Ctrl+A+B"), None, "两个普通按键");
        assert_eq!(parse("Ctrl+F25"), None);
        assert_eq!(parse("Ctrl+音"), None);
    }

    fn output(id: &str, is_default: bool) -> OutputDevice {
        OutputDevice {
            id: id.into(),
            name: id.into(),
            kind: OutputKind::Speakers,
            is_default,
            is_communications: is_default,
        }
    }

    #[test]
    fn 按顺序切换到下一个常用设备并跳过未连接的() {
        let favorites = ["a", "b", "c"].map(String::from);
        let outputs = [output("a", true), output("c", false), output("x", false)];
        assert_eq!(next_favorite(&favorites, &outputs), Some("c"), "b 未连接");
        let outputs = [output("a", false), output("c", true)];
        assert_eq!(
            next_favorite(&favorites, &outputs),
            Some("a"),
            "最后一个之后回到第一个"
        );
    }

    #[test]
    fn 当前设备不是常用设备时切到第一个() {
        let favorites = ["a", "b"].map(String::from);
        let outputs = [output("a", false), output("b", false), output("x", true)];
        assert_eq!(next_favorite(&favorites, &outputs), Some("a"));
        assert_eq!(
            next_favorite(&favorites, &[output("x", true)]),
            None,
            "常用设备都没连接"
        );
    }
}
