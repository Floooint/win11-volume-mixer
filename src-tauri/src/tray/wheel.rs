//! 滚轮调节系统音量：托盘图标上，以及（设置项 `taskbarWheel` 开启时）整个任务栏上。
//!
//! 托盘图标和任务栏都不会把滚轮消息交给本程序，因此注册全局 Raw Input（`RIDEV_INPUTSINK`，
//! 程序不在前台也能收到）：
//! - 只有托盘图标时，鼠标移入图标才注册，移出图标区域后立即注销，平时不监听任何全局输入；
//! - 开启任务栏滚轮后一直注册，收到滚轮时判断光标下的窗口是否属于任务栏。鼠标移动也会送达，
//!   但只读取一次输入数据就返回，不做其他处理；鼠标不动时没有任何开销。
//!
//! 设置项 `prewarmOnHover` 开启时同样保持注册，借鼠标移动判断光标是否进入 / 离开主任务栏右侧的
//! 托盘区，用于预加载窗口（见 `window::taskbar_hover`）。每次移动只比较光标与缓存的托盘区矩形，
//! 在矩形内且尚未确认时才用 `WindowFromPoint` 确认（全屏程序可能盖住任务栏）。
//!
//! 每格调节的幅度、提示音（有应用发声时可不播放）和是否显示系统音量浮层由设置项
//! `wheelStep` / `wheelFeedback` / `wheelFeedbackQuietWhenPlaying` /
//! `wheelOsd` 决定（见 `osd.rs`）。
//!
//! 设置了“按住键 + 滚轮”的组合键时也一直注册：按住组合键滚动，在任何位置都调节总音量或前台应用的
//! 音量（见 `wheel_block.rs`，它另外负责不让前台程序收到这次滚轮）。
//!
//! 调音量不用 `WH_MOUSE_LL` 钩子：前台窗口是管理员权限等高完整性进程时，钩子收不到输入。
//! EarTrumpet 使用同样的做法。接收窗口、注册和注销都在主线程上。

use std::cell::RefCell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::{
    GetRawInputData, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RID_INPUT,
    RIDEV_INPUTSINK, RIDEV_REMOVE, RIM_TYPEMOUSE, RegisterRawInputDevices,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, FindWindowExW, GA_ROOT, GetAncestor, GetClassNameW,
    GetCursorPos, GetWindowRect, HWND_MESSAGE, RI_MOUSE_WHEEL, RegisterClassW, WINDOW_EX_STYLE,
    WINDOW_STYLE, WM_INPUT, WNDCLASSW, WindowFromPoint,
};
use windows_core::w;

use super::osd;
use super::wheel_block::{self, Target};
use crate::audio::{AudioService, Command};
use crate::config::Config;
use crate::feedback::Feedback;
use crate::window::Rect;

/// 标准滚轮一格的增量；高精度滚轮每次给出更小的值，累积到一格再调节。
const WHEEL_DELTA: i32 = 120;
/// 滚轮停止多久后播放提示音，与窗口内一致。
const FEEDBACK_DELAY: Duration = Duration::from_millis(250);

/// 通用桌面控件 / 鼠标，见 HID Usage Tables。
const HID_USAGE_PAGE_GENERIC: u16 = 0x01;
const HID_USAGE_GENERIC_MOUSE: u16 = 0x02;

/// 主任务栏和其他显示器上的任务栏的窗口类名。
const TASKBAR_CLASSES: [&str; 2] = ["Shell_TrayWnd", "Shell_SecondaryTrayWnd"];

/// 缓存的托盘区矩形多久重新读取一次（任务栏可能移动、显示器可能变化）。
const TRAY_AREA_TTL: Duration = Duration::from_secs(2);

struct Listener {
    /// 接收 `WM_INPUT` 的消息专用窗口，首次使用时创建，之后一直保留。
    hwnd: HWND,
    app: AppHandle,
    /// 托盘图标区域（物理像素），与 `GetCursorPos` 的坐标一致。鼠标不在图标上时为 `None`。
    tray: Option<Rect>,
    /// 任务栏滚轮已开启：一直保持注册。
    taskbar: bool,
    /// 悬停任务栏时预加载窗口已开启：一直保持注册，跟踪光标是否在托盘区上。
    prewarm: bool,
    /// 主任务栏托盘区的矩形（物理像素）及读取时间。
    tray_area: Option<Rect>,
    tray_area_read_at: Option<Instant>,
    /// 光标是否在托盘区矩形内。
    in_tray_area: bool,
    /// 已通知窗口模块的“光标在托盘区上”状态。
    over_taskbar: bool,
    registered: bool,
    /// 尚未凑满一格的滚轮增量。
    remainder: i32,
}

thread_local! {
    static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) };
}

/// 最新的“光标在托盘区上”状态。通知经异步任务转发，先后可能颠倒，执行时以这里为准。
static OVER_TASKBAR: AtomicBool = AtomicBool::new(false);

/// 每次滚动加一，延迟播放提示音时据此判断滚轮是否已停止。
static WHEEL_SEQ: AtomicU64 = AtomicU64::new(0);

/// 取得（必要时创建）监听器并执行 `f`。只能在主线程调用。
fn with_listener(app: &AppHandle, f: impl FnOnce(&mut Listener)) {
    LISTENER.with_borrow_mut(|listener| {
        if listener.is_none() {
            match create_window() {
                Ok(hwnd) => {
                    *listener = Some(Listener {
                        hwnd,
                        app: app.clone(),
                        tray: None,
                        taskbar: false,
                        prewarm: false,
                        tray_area: None,
                        tray_area_read_at: None,
                        in_tray_area: false,
                        over_taskbar: false,
                        registered: false,
                        remainder: 0,
                    })
                }
                Err(e) => {
                    eprintln!("[tray] 无法创建滚轮接收窗口：{e}");
                    return;
                }
            }
        }
        if let Some(listener) = listener {
            f(listener);
        }
    });
}

/// 鼠标进入或在托盘图标上移动。
pub fn hover(app: &AppHandle, rect: Rect) {
    with_listener(app, |listener| {
        listener.tray = Some(rect);
        listener.update();
    });
}

/// 鼠标离开托盘图标。托盘的离开事件并不总能及时送达，收到输入时也会自行检查。
pub fn leave() {
    LISTENER.with_borrow_mut(|listener| {
        if let Some(listener) = listener {
            listener.tray = None;
            listener.update();
        }
    });
}

/// 开启或关闭任务栏滚轮。只能在主线程调用。
pub fn set_taskbar(app: &AppHandle, enabled: bool) {
    with_listener(app, |listener| {
        listener.taskbar = enabled;
        listener.update();
    });
}

/// 按设置中的“按住键 + 滚轮”组合键安装或卸载滚轮屏蔽，并保持或取消注册。只能在主线程调用。
pub fn set_modifiers(app: &AppHandle, master: Option<&str>, foreground: Option<&str>) {
    wheel_block::apply(master, foreground);
    with_listener(app, |listener| listener.update());
}

/// 开启或关闭悬停任务栏时预加载窗口。只能在主线程调用。
pub fn set_prewarm(app: &AppHandle, enabled: bool) {
    with_listener(app, |listener| {
        listener.prewarm = enabled;
        if !enabled {
            listener.in_tray_area = false;
            listener.over_taskbar = false;
            OVER_TASKBAR.store(false, Ordering::SeqCst);
            crate::window::stop_prewarm(app);
        }
        listener.update();
    });
}

impl Listener {
    /// 需要监听（鼠标在托盘图标上，或开启了任务栏滚轮 / 预加载 / 按住键滚轮）时注册，否则注销。
    fn update(&mut self) {
        let wanted = self.taskbar || self.prewarm || self.tray.is_some() || wheel_block::enabled();
        if wanted == self.registered {
            return;
        }
        let device = RAWINPUTDEVICE {
            usUsagePage: HID_USAGE_PAGE_GENERIC,
            usUsage: HID_USAGE_GENERIC_MOUSE,
            dwFlags: if wanted {
                RIDEV_INPUTSINK
            } else {
                RIDEV_REMOVE
            },
            hwndTarget: if wanted { self.hwnd } else { HWND::default() },
        };
        match unsafe { RegisterRawInputDevices(&[device], size_of::<RAWINPUTDEVICE>() as u32) } {
            Ok(()) => self.registered = wanted,
            Err(e) => eprintln!("[tray] 无法注册 / 注销滚轮输入：{e}"),
        }
        self.remainder = 0;
    }

    /// 处理一次鼠标输入。只发送请求，不等待结果。
    fn on_input(&mut self, wheel_delta: Option<i32>) {
        if self.prewarm {
            self.track_taskbar_hover();
        }
        // 按住设置的组合键滚动：在任何位置都调节，不看光标在哪里。
        if let Some(delta) = wheel_delta
            && let Some(target) = wheel_block::target()
        {
            wheel_block::mask_menu_key();
            let notches = take_steps(&mut self.remainder, delta);
            if notches != 0 {
                match target {
                    Target::Master => adjust_master(&self.app, notches, false),
                    Target::ForegroundApp => adjust_foreground_app(&self.app, notches),
                }
            }
            return;
        }
        // 只开启了托盘图标滚轮时，每次输入都检查光标是否仍在图标上，移出即注销。
        let on_tray = || {
            self.tray
                .is_some_and(|rect| cursor().is_some_and(|pt| contains(&rect, pt)))
        };
        if !self.taskbar && !on_tray() {
            // 只为预加载或按住键滚轮保持注册时，这里什么也不用做。
            if self.tray.take().is_some() {
                self.update();
            }
            return;
        }
        let Some(delta) = wheel_delta else {
            return;
        };
        // 开启任务栏滚轮时，只在滚轮事件上判断位置，鼠标移动不做任何处理。
        if self.taskbar {
            let Some(pt) = cursor() else {
                return;
            };
            let on_tray = self.tray.is_some_and(|rect| contains(&rect, pt));
            if !on_tray && !over_taskbar(pt) {
                self.tray = None;
                self.remainder = 0;
                return;
            }
        }
        let notches = take_steps(&mut self.remainder, delta);
        if notches != 0 {
            adjust_master(&self.app, notches, false);
        }
    }
}

/// 把系统音量调高（`notches` 为正）或调低 `notches` 格，每格为设置中的“每次调节幅度”。
/// 按设置显示 Windows 音量浮层、调节停止后播放提示音。托盘 / 任务栏滚轮、按住键 + 滚轮和音量快捷键共用。
/// `fade`：按“音量渐变”设置渐变（快捷键），滚轮不渐变。
pub fn adjust_master(app: &AppHandle, notches: i32, fade: bool) {
    let (step, feedback, quiet_when_playing, show_osd, fade) = app.state::<Config>().read(|s| {
        (
            s.wheel_step,
            s.wheel_feedback,
            s.wheel_feedback_quiet_when_playing,
            s.wheel_osd,
            s.fade_time().filter(|_| fade),
        )
    });
    // 渐变时不显示浮层：浮层要让系统改一次音量，系统的修改不渐变，两者只能取一，渐变优先。
    let (direct, system) = split(notches, step, show_osd && fade.is_none());
    if system == 0 {
        app.state::<AudioService>()
            .post(|reply| Command::AdjustMasterVolume(direct as f32 / 100.0, fade, reply));
    } else {
        adjust_with_osd(app.clone(), direct, system);
    }
    if feedback {
        schedule_feedback(app.clone(), quiet_when_playing);
    }
}

/// 把前台窗口所属应用的音量调高或调低 `notches` 格（每格为设置中的“每次调节幅度”），调节停止后按设置
/// 播放提示音。前台应用没有在发声时什么也不做。系统音量浮层显示的是总音量，这里不显示。
fn adjust_foreground_app(app: &AppHandle, notches: i32) {
    let Some(pid) = crate::foreground::foreground_pid() else {
        return;
    };
    let (step, feedback, quiet_when_playing) = app.state::<Config>().read(|s| {
        (
            s.wheel_step,
            s.wheel_feedback,
            s.wheel_feedback_quiet_when_playing,
        )
    });
    let delta = (notches * step as i32) as f32 / 100.0;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let adjusted = app
            .state::<AudioService>()
            .request(|reply| Command::AdjustProcessVolume(pid, delta, reply))
            .await;
        if adjusted.is_ok() && feedback {
            schedule_feedback(app.clone(), quiet_when_playing);
        }
    });
}

/// 切换系统静音（静音快捷键）。按设置显示 Windows 音量浮层：交给系统切换，与键盘静音键相同。
/// 开着“音量渐变”时由本程序渐变，不显示浮层，见 `adjust_master`。
pub fn toggle_mute(app: &AppHandle) {
    let (show_osd, fade) = app.state::<Config>().read(|s| (s.wheel_osd, s.fade_time()));
    if !(show_osd && fade.is_none() && osd::toggle_mute()) {
        app.state::<AudioService>()
            .post(|reply| Command::ToggleMasterMute(fade, reply));
    }
}

impl Listener {
    /// 光标进入或离开托盘区时通知窗口模块。
    fn track_taskbar_hover(&mut self) {
        let Some(pt) = cursor() else {
            return;
        };
        if self
            .tray_area_read_at
            .is_none_or(|t| t.elapsed() > TRAY_AREA_TTL)
        {
            self.tray_area = tray_area();
            self.tray_area_read_at = Some(Instant::now());
        }
        let in_rect = self.tray_area.is_some_and(|rect| contains(&rect, pt));
        // 在矩形内但还没确认在任务栏上（进入时被提示框、全屏程序等盖住）时，每次移动都重新确认。
        if in_rect == self.in_tray_area && (!in_rect || self.over_taskbar) {
            return;
        }
        self.in_tray_area = in_rect;
        let over = in_rect && over_taskbar(pt);
        if over == self.over_taskbar {
            return;
        }
        self.over_taskbar = over;
        OVER_TASKBAR.store(over, Ordering::SeqCst);
        // 这里在窗口过程内，不能直接创建 WebView（创建期间会处理消息，出错时也无法跨过系统回调展开）。
        // 在主线程上调用 `run_on_main_thread` 会立即执行，因此先转到异步任务，再由它投递回事件循环。
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::window::taskbar_hover(&handle, OVER_TASKBAR.load(Ordering::SeqCst));
            });
        });
    }
}

/// 主任务栏右侧托盘区（通知区域，含隐藏图标按钮和时钟）的窗口矩形。其他显示器上的任务栏没有托盘图标。
fn tray_area() -> Option<Rect> {
    // SAFETY: 只查找窗口并读取其矩形；窗口随时可能消失，失败时返回 `None`。
    let taskbar = unsafe { FindWindowExW(None, None, w!("Shell_TrayWnd"), None) }.ok()?;
    let area = unsafe { FindWindowExW(Some(taskbar), None, w!("TrayNotifyWnd"), None) }.ok()?;
    let mut rect = Default::default();
    unsafe { GetWindowRect(area, &mut rect) }.ok()?;
    Some(Rect {
        x: rect.left.into(),
        y: rect.top.into(),
        width: (rect.right - rect.left).into(),
        height: (rect.bottom - rect.top).into(),
    })
}

fn cursor() -> Option<POINT> {
    let mut pt = POINT::default();
    unsafe { GetCursorPos(&mut pt) }.ok().map(|()| pt)
}

/// 光标下的窗口是否属于任务栏（主任务栏或其他显示器上的任务栏）。
/// `WindowFromPoint` 不受其他进程权限的限制，前台是管理员权限窗口时也能判断。
fn over_taskbar(pt: POINT) -> bool {
    let root = unsafe { GetAncestor(WindowFromPoint(pt), GA_ROOT) };
    if root.is_invalid() {
        return false;
    }
    let mut class = [0u16; 64];
    let len = unsafe { GetClassNameW(root, &mut class) };
    let class = String::from_utf16_lossy(&class[..len.max(0) as usize]);
    is_taskbar_class(&class)
}

fn is_taskbar_class(class: &str) -> bool {
    TASKBAR_CLASSES.contains(&class)
}

fn create_window() -> windows_core::Result<HWND> {
    let class = w!("Win11VolumeMixerTrayWheel");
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
    if msg == WM_INPUT
        && let Some(wheel) = read_mouse(HRAWINPUT(lparam.0 as *mut c_void))
    {
        let _ = LISTENER.try_with(|listener| {
            if let Ok(mut listener) = listener.try_borrow_mut()
                && let Some(listener) = listener.as_mut()
            {
                listener.on_input(wheel);
            }
        });
    }
    // WM_INPUT 也必须交给 DefWindowProc，系统才会释放输入数据。
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// 读取一次鼠标输入：不是鼠标输入时返回 `None`；是鼠标输入时返回滚轮增量（没有滚动为 `None`）。
fn read_mouse(handle: HRAWINPUT) -> Option<Option<i32>> {
    // SAFETY: RAWINPUT 足以容纳鼠标输入，GetRawInputData 按 size 写入不超出缓冲区。
    let mut raw: RAWINPUT = unsafe { std::mem::zeroed() };
    let mut size = size_of::<RAWINPUT>() as u32;
    let read = unsafe {
        GetRawInputData(
            handle,
            RID_INPUT,
            Some(&mut raw as *mut RAWINPUT as *mut c_void),
            &mut size,
            size_of::<RAWINPUTHEADER>() as u32,
        )
    };
    if read == u32::MAX || read == 0 || raw.header.dwType != RIM_TYPEMOUSE.0 {
        return None;
    }
    // SAFETY: dwType 为鼠标时 data 中有效的是 mouse。
    let buttons = unsafe { raw.data.mouse.Anonymous.Anonymous };
    let wheel = (buttons.usButtonFlags as u32 & RI_MOUSE_WHEEL != 0)
        // 滚动量为有符号数，向上为正。
        .then_some(buttons.usButtonData as i16 as i32);
    Some(wheel)
}

/// 滚轮停止后播放一次提示音，与窗口内滚轮调节的反馈一致。
/// `quiet_when_playing` 时，有应用正在发声就不播放。
fn schedule_feedback(app: AppHandle, quiet_when_playing: bool) {
    let seq = WHEEL_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    // 用异步任务等待，快速滚动时不会每格都新建一个系统线程。
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FEEDBACK_DELAY).await;
        if WHEEL_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }
        if quiet_when_playing {
            let playing = app
                .state::<AudioService>()
                .request(Command::AnyAppPlaying)
                .await;
            // 查询失败时照常播放。
            if playing.unwrap_or(false) {
                return;
            }
        }
        app.state::<Feedback>().play();
    });
}

fn contains(rect: &Rect, pt: POINT) -> bool {
    let (x, y) = (pt.x as f64, pt.y as f64);
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

/// 先直接调节 `direct` 个百分点，完成后再让系统调节 `system`（±1）次 2% 并显示浮层。
/// 必须等直接调节完成：步长为 1% 时两部分方向相反（-1% 再 +2%），若系统先调，
/// 在 0% 或 100% 处会被截断，结果出错。找不到任务栏窗口时这 2% 也直接调节。
fn adjust_with_osd(app: AppHandle, direct: i32, system: i32) {
    tauri::async_runtime::spawn(async move {
        let audio = app.state::<AudioService>();
        if direct != 0 {
            let _ = audio
                .request(|reply| Command::AdjustMasterVolume(direct as f32 / 100.0, None, reply))
                .await;
        }
        if !osd::adjust(system > 0) {
            let fallback = (system * osd::SYSTEM_STEP as i32) as f32 / 100.0;
            audio.post(|reply| Command::AdjustMasterVolume(fallback, None, reply));
        }
    });
}

/// 把 `notches` 格滚轮（向上为正）、每格 `step`% 的调节分成两部分：
/// 本程序直接调节的百分点，以及交给系统调节（每次 2%，同时显示音量浮层）的次数。
/// 与 Windhawk 的做法一致，每次滚动只让系统调节一次，其余直接调节，避免浮层反复刷新。
/// 总量不足 2% 时（步长 1%）直接调节部分为反方向，如 +1% = -1% + 系统 +2%。
fn split(notches: i32, step: u32, show_osd: bool) -> (i32, i32) {
    let total = notches * step as i32;
    if !show_osd || total == 0 {
        return (total, 0);
    }
    let system = total.signum();
    (total - system * osd::SYSTEM_STEP as i32, system)
}

/// 累积滚轮增量，返回凑满的格数（向上为正），余数留到下次。
fn take_steps(remainder: &mut i32, delta: i32) -> i32 {
    *remainder += delta;
    let steps = *remainder / WHEEL_DELTA;
    *remainder %= WHEEL_DELTA;
    steps
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 标准滚轮每格调节一次() {
        let mut remainder = 0;
        assert_eq!(take_steps(&mut remainder, 120), 1);
        assert_eq!(take_steps(&mut remainder, -240), -2);
        assert_eq!(remainder, 0);
    }

    #[test]
    fn 高精度滚轮小增量累积到一格才调节() {
        let mut remainder = 0;
        assert_eq!(take_steps(&mut remainder, 50), 0);
        assert_eq!(take_steps(&mut remainder, 50), 0);
        assert_eq!(take_steps(&mut remainder, 50), 1);
        assert_eq!(remainder, 30);
        // 反向滚动先抵消余数。
        assert_eq!(take_steps(&mut remainder, -40), 0);
        assert_eq!(remainder, -10);
    }

    #[test]
    fn 只处理图标区域内的滚动() {
        let rect = Rect {
            x: 100.0,
            y: 50.0,
            width: 24.0,
            height: 40.0,
        };
        assert!(contains(&rect, POINT { x: 100, y: 50 }));
        assert!(contains(&rect, POINT { x: 123, y: 89 }));
        assert!(!contains(&rect, POINT { x: 124, y: 60 }));
        assert!(!contains(&rect, POINT { x: 110, y: 49 }));
    }

    #[test]
    fn 按步长和浮层设置拆分调节量() {
        assert_eq!(split(1, 2, false), (2, 0));
        assert_eq!(
            split(-3, 5, false),
            (-15, 0),
            "不显示浮层时任意步长都直接调节"
        );
        assert_eq!(split(1, 2, true), (0, 1), "2% 全部交给系统");
        assert_eq!(split(1, 1, true), (-1, 1), "1% = -1% + 系统 +2%");
        assert_eq!(split(-1, 1, true), (1, -1));
        assert_eq!(split(3, 1, true), (1, 1));
        assert_eq!(split(1, 6, true), (4, 1));
        assert_eq!(split(-2, 4, true), (-6, -1));
        assert_eq!(split(0, 4, true), (0, 0));
    }

    #[test]
    fn 识别主任务栏和副屏任务栏() {
        assert!(is_taskbar_class("Shell_TrayWnd"));
        assert!(is_taskbar_class("Shell_SecondaryTrayWnd"));
        assert!(!is_taskbar_class("Progman"));
        assert!(
            !is_taskbar_class("shell_traywnd"),
            "类名区分大小写，与系统一致"
        );
    }

    #[test]
    fn 光标下为任务栏时能识别() {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowRect};
        assert!(
            !over_taskbar(POINT {
                x: -100000,
                y: -100000
            }),
            "屏幕外不是任务栏"
        );
        // 取任务栏窗口的中心点。没有任务栏（如服务器核心版）或任务栏自动隐藏时跳过。
        let Ok(taskbar) = (unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }) else {
            return;
        };
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(taskbar, &mut rect) }.is_err() || rect.bottom - rect.top < 8 {
            return;
        }
        let center = POINT {
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
        };
        // 其他置顶窗口可能恰好盖住中心点，只在确实取到任务栏时断言。
        let root = unsafe { GetAncestor(WindowFromPoint(center), GA_ROOT) };
        if root == taskbar {
            assert!(over_taskbar(center));
        }
    }
}
