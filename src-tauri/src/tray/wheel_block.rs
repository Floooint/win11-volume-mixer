//! “按住键 + 滚轮调音量”用到的两样东西：判断设置的那组键是否正被按住，以及按住时不让前台程序
//! 收到滚轮。
//!
//! 一组键可以是任意几个键（最多 `MAX_KEYS` 个），区分左右，如 `LCtrl+LAlt`、`RShift`、`CapsLock`、
//! `Mouse4`（鼠标侧键）。键名与设置页录入时生成的一致，见 `key_code`。Fn 键由键盘自己处理，
//! 系统收不到，不能使用。
//!
//! 调音量仍由 `wheel.rs` 的 Raw Input 完成（前台是管理员权限窗口时也收得到）。这里只装一个
//! `WH_MOUSE_LL` 钩子把滚轮消息吃掉；前台是管理员权限窗口时钩子收不到输入，滚轮屏蔽不了，
//! 音量照常调节。直接读取 Raw Input 的程序（少数游戏）同样屏蔽不了。
//!
//! 钩子装在单独的线程上：系统要等钩子返回才继续分发鼠标输入，主线程忙（如创建窗口）时会拖慢
//! 整个系统的鼠标。只在设置了组合键时安装，都清空后卸载。

use std::sync::Mutex;

use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
    VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, MSG, PostThreadMessageW, SetWindowsHookExW,
    UnhookWindowsHookEx, WH_MOUSE_LL, WM_MOUSEWHEEL, WM_QUIT,
};

/// 一组键最多几个。
pub const MAX_KEYS: usize = 4;

/// 左右 Ctrl、Shift、Alt、Win 的虚拟键码：只有它们按下时，才要求“没有多按别的修饰键”。
const MODIFIER_CODES: [u16; 8] = [0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C];
/// 左右 Alt、Win：按住它们滚动后松开，前台程序会当成单独按了一下（见 `mask_menu_key`）。
const MENU_CODES: [u16; 4] = [0xA4, 0xA5, 0x5B, 0x5C];

/// 一组键的虚拟键码，已排序去重。
type Combo = Vec<u16>;

/// 按住时滚轮调总音量、调前台应用音量的两组键；为空表示未设置。
static COMBOS: Mutex<(Combo, Combo)> = Mutex::new((Vec::new(), Vec::new()));

/// 钩子线程的线程标识，没有安装时为 `None`。
static HOOK_THREAD: Mutex<Option<u32>> = Mutex::new(None);

/// 按住组合键滚动时调节的对象。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Master,
    ForegroundApp,
}

/// 键名对应的虚拟键码。名称与设置页录入时生成的一致（`src/components/ShortcutSettings.tsx`）。
fn key_code(name: &str) -> Option<u16> {
    let upper = name.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() == 1 && (bytes[0].is_ascii_uppercase() || bytes[0].is_ascii_digit()) {
        // A–Z、0–9 的虚拟键码与 ASCII 码相同。
        return Some(u16::from(bytes[0]));
    }
    if let Some(n) = upper.strip_prefix('F').and_then(|n| n.parse::<u16>().ok())
        && (1..=24).contains(&n)
    {
        return Some(0x70 + n - 1);
    }
    if let Some(n) = upper
        .strip_prefix("NUM")
        .and_then(|n| n.parse::<u16>().ok())
        && n <= 9
    {
        return Some(0x60 + n);
    }
    Some(match upper.as_str() {
        "LSHIFT" => 0xA0,
        "RSHIFT" => 0xA1,
        "LCTRL" => 0xA2,
        "RCTRL" => 0xA3,
        "LALT" => 0xA4,
        "RALT" => 0xA5,
        "LWIN" => 0x5B,
        "RWIN" => 0x5C,
        "CAPSLOCK" => 0x14,
        "TAB" => 0x09,
        "SPACE" => 0x20,
        "MENU" => 0x5D,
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
        "SCROLLLOCK" => 0x91,
        "PAUSE" => 0x13,
        "`" => 0xC0,
        "-" => 0xBD,
        "=" => 0xBB,
        "[" => 0xDB,
        "]" => 0xDD,
        "\\" => 0xDC,
        ";" => 0xBA,
        "'" => 0xDE,
        "," => 0xBC,
        "." => 0xBE,
        "/" => 0xBF,
        "NUMADD" => 0x6B,
        "NUMSUB" => 0x6D,
        "NUMMUL" => 0x6A,
        "NUMDIV" => 0x6F,
        "NUMDOT" => 0x6E,
        // 鼠标中键和两个侧键。
        "MOUSE3" => 0x04,
        "MOUSE4" => 0x05,
        "MOUSE5" => 0x06,
        _ => return None,
    })
}

/// 把 `LCtrl+LAlt` 这样的一组键解析为虚拟键码（排序去重）；为空、含有不认识的键或超过
/// `MAX_KEYS` 个时为 `None`。
fn parse(text: &str) -> Option<Combo> {
    let mut codes = text
        .split('+')
        .map(|part| key_code(part.trim()))
        .collect::<Option<Combo>>()?;
    codes.sort_unstable();
    codes.dedup();
    (!codes.is_empty() && codes.len() <= MAX_KEYS).then_some(codes)
}

/// 一组键的写法是否有效（设置规范化时使用）。
pub fn is_valid(text: &str) -> bool {
    parse(text).is_some()
}

/// 两组键是否相同（不看书写顺序和大小写）。
pub fn same(a: &str, b: &str) -> bool {
    parse(a).is_some_and(|a| Some(a) == parse(b))
}

/// 按设置更新两组键，并安装或卸载钩子。可在任意线程调用。
pub fn apply(master: Option<&str>, app: Option<&str>) {
    let master = master.and_then(parse).unwrap_or_default();
    let app = app.and_then(parse).unwrap_or_default();
    let wanted = !master.is_empty() || !app.is_empty();
    if let Ok(mut combos) = COMBOS.lock() {
        *combos = (master, app);
    }
    let Ok(mut thread) = HOOK_THREAD.lock() else {
        return;
    };
    match *thread {
        None if wanted => {
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || run_hook(tx));
            *thread = rx.recv().ok().flatten();
        }
        Some(id) if !wanted => {
            // SAFETY: 向本进程的钩子线程投递退出消息；线程已结束时调用只会失败。
            let _ = unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) };
            *thread = None;
        }
        _ => {}
    }
}

/// 是否设置了任一组键（`wheel.rs` 据此保持 Raw Input 注册）。
pub fn enabled() -> bool {
    COMBOS
        .lock()
        .is_ok_and(|c| !c.0.is_empty() || !c.1.is_empty())
}

/// 某一组键正被按住时，返回对应的调节对象。
pub fn target() -> Option<Target> {
    let combos = COMBOS.lock().ok()?;
    target_of(&combos.0, &combos.1, is_down)
}

fn is_down(code: u16) -> bool {
    // SAFETY: 只读取按键状态。
    unsafe { GetAsyncKeyState(i32::from(code)) < 0 }
}

/// 一组键算“按住”：组里的键都按着，并且没有多按不在组里的修饰键（设置为左 Ctrl+左 Alt 时，
/// 再多按一个 Shift 不算）。这样两组键可以一组包含另一组，也不会挡住 Ctrl+Shift+滚轮这类操作。
fn held(combo: &[u16], down: impl Fn(u16) -> bool) -> bool {
    !combo.is_empty()
        && combo.iter().all(|&code| down(code))
        && MODIFIER_CODES
            .iter()
            .all(|code| combo.contains(code) || !down(*code))
}

fn target_of(master: &[u16], app: &[u16], down: impl Fn(u16) -> bool + Copy) -> Option<Target> {
    match (held(master, down), held(app, down)) {
        // 都满足（两组只差普通键）时取键更多的一组。
        (true, true) if app.len() > master.len() => Some(Target::ForegroundApp),
        (true, _) => Some(Target::Master),
        (false, true) => Some(Target::ForegroundApp),
        (false, false) => None,
    }
}

/// 按住 Alt 或 Win 滚动后松开，前台程序会把它当成单独按了一下 Alt / Win（激活菜单栏、打开开始菜单）。
/// 发送一个没有任何功能的按键（vkE8，AutoHotkey 也用它），系统就不再这样处理。
pub fn mask_menu_key() {
    if !MENU_CODES.iter().any(|&code| is_down(code)) {
        return;
    }
    let key = |up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0xE8),
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                ..Default::default()
            },
        },
    };
    // SAFETY: 传入的是完整初始化的 INPUT 数组。
    unsafe { SendInput(&[key(false), key(true)], size_of::<INPUT>() as i32) };
}

/// 钩子线程：安装钩子后把线程标识发回（失败时发回 `None`），然后运行消息循环直到收到 `WM_QUIT`。
fn run_hook(ready: std::sync::mpsc::Sender<Option<u32>>) {
    // SAFETY: 钩子过程是本模块的函数；钩子在本线程退出消息循环后卸载。
    let hook = match unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), None, 0) } {
        Ok(hook) => hook,
        Err(e) => {
            eprintln!("[tray] 无法安装滚轮钩子：{e}");
            let _ = ready.send(None);
            return;
        }
    };
    let _ = ready.send(Some(unsafe { GetCurrentThreadId() }));
    let mut msg = MSG::default();
    // SAFETY: 标准消息循环。低级钩子靠本线程取消息来调用。
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            DispatchMessageW(&msg);
        }
        let _ = UnhookWindowsHookEx(hook);
    }
}

unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && wparam.0 as u32 == WM_MOUSEWHEEL && target().is_some() {
        // 吃掉滚轮：前台程序收不到。音量由 Raw Input 调节。
        return LRESULT(1);
    }
    // SAFETY: 按约定把消息交给下一个钩子。
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LSHIFT: u16 = 0xA0;
    const LCTRL: u16 = 0xA2;
    const RCTRL: u16 = 0xA3;
    const LALT: u16 = 0xA4;
    const CAPS: u16 = 0x14;

    #[test]
    fn 解析一组键() {
        assert_eq!(parse("LCtrl+LAlt"), Some(vec![LCTRL, LALT]));
        assert_eq!(
            parse("lalt + lctrl"),
            parse("LCtrl+LAlt"),
            "不看顺序和大小写"
        );
        assert_eq!(parse("CapsLock"), Some(vec![CAPS]), "可以只有一个普通键");
        assert_eq!(parse("RCtrl+F13+Mouse4"), Some(vec![0x05, 0x7C, RCTRL]));
        assert_eq!(parse(""), None);
        assert_eq!(parse("Ctrl+Alt"), None, "必须写明左右");
        assert_eq!(parse("LCtrl+Fn"), None, "系统收不到 Fn");
        assert_eq!(parse("A+B+C+D+E"), None, "最多 4 个键");
        assert!(same("LCtrl+LAlt", "LALT+LCTRL") && !same("LCtrl", "RCtrl"));
        assert!(!same("", ""), "无效的不算相同");
    }

    #[test]
    fn 组里的键都按着且没有多按修饰键才算() {
        let down = |keys: &'static [u16]| move |code: u16| keys.contains(&code);
        let combo = [LCTRL, LALT];
        assert!(held(&combo, down(&[LCTRL, LALT])));
        assert!(!held(&combo, down(&[LCTRL])), "少按一个");
        assert!(!held(&combo, down(&[LCTRL, LALT, LSHIFT])), "多按了 Shift");
        assert!(!held(&combo, down(&[RCTRL, LALT])), "区分左右");
        assert!(held(&combo, down(&[LCTRL, LALT, 0x41])), "多按普通键不影响");
        assert!(held(&[CAPS], down(&[CAPS])));
        assert!(!held(&[CAPS], down(&[CAPS, LCTRL])));
        assert!(!held(&[], down(&[])), "没设置时什么都不按不算");
    }

    #[test]
    fn 两组键分别对应总音量和前台应用() {
        let down = |keys: &'static [u16]| move |code: u16| keys.contains(&code);
        let (master, app) = ([LCTRL, LALT], [LCTRL, LALT, LSHIFT]);
        assert_eq!(
            target_of(&master, &app, down(&[LCTRL, LALT])),
            Some(Target::Master)
        );
        assert_eq!(
            target_of(&master, &app, down(&[LCTRL, LALT, LSHIFT])),
            Some(Target::ForegroundApp)
        );
        assert_eq!(target_of(&master, &app, down(&[LCTRL])), None);
        // 两组只差一个普通键：都满足时取键更多的一组。
        let (master, app) = ([LCTRL], [LCTRL, CAPS]);
        assert_eq!(
            target_of(&master, &app, down(&[LCTRL, CAPS])),
            Some(Target::ForegroundApp)
        );
        assert_eq!(
            target_of(&master, &app, down(&[LCTRL])),
            Some(Target::Master)
        );
        assert_eq!(target_of(&[], &[], down(&[])), None);
    }
}
