//! 主窗口：定位到托盘附近、显示 / 隐藏、失焦自动隐藏。
//!
//! 隐藏后的行为由设置项 [`WindowPolicy`] 决定：常驻（保留界面）、静默（立即释放界面）、
//! 智能（保留一段时间，超时未打开再释放）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::async_runtime::JoinHandle;
use tauri::utils::config::WindowConfig;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use crate::animation::{self, Generation, Motion};
use crate::audio::{AudioService, AudioSnapshot, Command};
use crate::config::{
    Config, PopupDirection, PopupStyle, Settings, ThemeMode, WIDTH_RANGE, WindowPolicy,
};
use crate::timing::{OpenTiming, TimingMark};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, ICoreWebView2Controller,
};
use webview2_com::ProcessFailedEventHandler;

pub const MAIN: &str = "main";

/// 窗口与任务栏之间的间距（物理像素，按 DPI 缩放前为 12 px）。
const MARGIN: f64 = 12.0;

/// 点击托盘图标时，窗口会先因失焦而隐藏，紧接着收到点击事件。
/// 在这个时间窗口内的点击视为“关闭”，不再重新打开。
const REOPEN_GUARD: Duration = Duration::from_millis(250);

/// 窗口固定方式，由标题栏的图钉按钮切换，只在本次运行中保持。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PinMode {
    /// 弹出面板：失焦自动隐藏，保持在最前。
    #[default]
    Normal,
    /// 定住：失焦不隐藏，可被其他窗口遮挡。
    Pinned,
    /// 定住并置顶：失焦不隐藏，始终在最前。
    PinnedOnTop,
}

impl PinMode {
    pub(crate) fn always_on_top(self) -> bool {
        self != Self::Pinned
    }

    fn hides_on_blur(self) -> bool {
        self == Self::Normal
    }
}

/// 窗口相关的全局状态。
#[derive(Default)]
pub struct WindowState {
    /// 最近一次因失焦而隐藏的时间。
    hidden_at: Mutex<Option<Instant>>,
    /// 按下托盘图标时窗口是否打开着，松开时据此决定打开还是关闭。
    open_at_press: Mutex<Option<bool>>,
    /// 正在创建的窗口：等前端首次渲染完成后再定位并显示，避免白屏闪烁。
    pending: Mutex<Option<Pending>>,
    /// 智能模式下的释放计时器；再次打开窗口时取消。
    release_timer: Mutex<Option<JoinHandle<()>>>,
    /// 释放计时器的代数：开始或取消计时都加一。到期后转到主线程释放，那时代数已变（期间打开了窗口）则不释放。
    release_generation: Generation,
    /// 预加载计时器的代数，用法同 `release_generation`。
    prewarm_generation: Generation,
    /// 已要求销毁主窗口、销毁还没完成（要经事件循环），期间 `main_window` 仍能取到它。
    /// 这时的打开请求记在 `pending` 中，销毁完成后重新创建窗口（见 `destroyed`）。
    releasing: AtomicBool,
    /// 窗口已创建、前端尚未首次渲染完成。此时打开要等 `ready`，否则会显示空白窗口。
    loading: AtomicBool,
    /// 光标是否在任务栏的托盘区上（设置项 `prewarmOnHover` 开启时才跟踪）。
    over_taskbar: AtomicBool,
    /// 窗口是为预加载而创建（或保留）的，还没有显示过；打开后清除，之后按运行模式处理。
    prewarmed: AtomicBool,
    /// 预加载计时器：光标进入托盘区后等待停留，或移出后等待释放；进入 / 移出托盘区或打开窗口时取消。
    prewarm_timer: Mutex<Option<JoinHandle<()>>>,
    /// 最近一次托盘图标位置，用于高度变化后重新定位，以及没有托盘位置的打开请求。
    last_tray: Mutex<Option<Rect>>,
    /// 滑出动画代数，打开窗口时递增以取消进行中的动画。
    animation: Generation,
    /// 是否正在播放滑出动画。
    hiding: AtomicBool,
    /// 是否正在播放滑入动画。此时尺寸变化交给滑入动画（见 `enter_size`），避免两处同时移动窗口。
    entering: AtomicBool,
    /// 滑入动画使用的窗口外框尺寸。滑入期间的高度变化只更新这里，由滑入动画逐帧应用；
    /// 滑入结束时在持有锁的情况下清除，之后的尺寸变化直接设置。
    enter_size: Mutex<Option<PhysicalSize<u32>>>,
    /// 为打开而新建窗口时的分段计时，前端报告内容就绪后输出并清除。
    open_timing: Mutex<Option<OpenTiming>>,
    /// 面板变矮后延迟缩小可见区域的代数：新的高度变化、收起窗口、宽度变化时加一，作废还没执行的缩小。
    resize: Generation,
    /// 面板贴着的边和高度，见 `fit_height`。
    panel: Mutex<Panel>,
    /// 前端上次报告的内容高度（逻辑像素），打开窗口时按它重新调整面板（见 `refit`）。
    content: Mutex<f64>,
    /// 首次创建窗口时的“硬件加速”设置。WebView2 的启动参数只在浏览器进程创建时生效，
    /// 且同一数据目录下参数必须一致，因此整个程序运行期间固定使用这个值，改设置后重启生效。
    hardware_acceleration: OnceLock<bool>,
    pin: Mutex<PinMode>,
    /// 启动时自动打开的窗口（快速入门、询问开机自启）在关闭快速入门或回答询问之前不因失焦隐藏：
    /// 启动程序的窗口（如安装程序）随后可能夺回焦点，询问会一闪而过。
    hold_open: AtomicBool,
}

struct Pending {
    tray: Option<Rect>,
    requested_at: Instant,
    /// 已因加载超时重建过一次窗口，再超时就不再重建（见 `reload`）。
    retried: bool,
}

/// 设置中的窗口宽度（逻辑像素）。
fn logical_width<R: Runtime, M: Manager<R>>(manager: &M) -> f64 {
    let width = manager.state::<Config>().read(|s| s.window_width);
    f64::from(width.clamp(*WIDTH_RANGE.start(), *WIDTH_RANGE.end()))
}

fn policy<R: Runtime, M: Manager<R>>(manager: &M) -> WindowPolicy {
    manager.state::<Config>().read(|s| s.window_policy)
}

/// 动画帧率：用户设置优先，否则跟随窗口所在显示器的刷新率。
fn fps<R: Runtime>(window: &tauri::Window<R>) -> u32 {
    let configured = window.state::<Config>().read(|s| s.animation_fps);
    let refresh_rate = configured.is_none().then(|| {
        let monitor = window.current_monitor().ok().flatten();
        animation::display_refresh_rate(monitor.as_ref().and_then(|m| m.name()).map(String::as_str))
    });
    animation::effective_fps(configured, refresh_rate.flatten())
}

fn cancel_release_timer<R: Runtime, M: Manager<R>>(manager: &M) {
    state_of(manager).release_generation.next();
    let timer = manager
        .state::<WindowState>()
        .release_timer
        .lock()
        .ok()
        .and_then(|mut t| t.take());
    if let Some(timer) = timer {
        timer.abort();
    }
}

/// 智能模式：窗口隐藏后开始计时，到期仍未打开则释放界面。
fn start_release_timer<R: Runtime>(window: &tauri::Window<R>) {
    cancel_release_timer(window);
    let generation = state_of(window).release_generation.next();
    let seconds = window.state::<Config>().read(|s| s.smart_release_seconds);
    let app = window.app_handle().clone();
    let timer = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(u64::from(seconds))).await;
        // 转到主线程检查并释放，与打开窗口（也在主线程）不会交错：否则检查通过后、销毁前点击打开，
        // 打开的正是马上被销毁的窗口，这一下就没反应。
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            // 计时期间用户可能打开了窗口或改了模式，到期时再确认一次。
            if state_of(&handle).release_generation.is_current(generation)
                && policy(&handle) == WindowPolicy::Smart
                && let Some(window) = main_window(&handle)
                && !window.is_visible().unwrap_or(true)
            {
                eprintln!("[window] 智能模式：{seconds} 秒未打开，释放界面");
                release(&handle, &window);
            }
        });
    });
    if let Ok(mut t) = window.state::<WindowState>().release_timer.lock() {
        *t = Some(timer);
    }
}

/// 光标移出托盘区后，预加载的窗口保留多久再释放。
const PREWARM_RELEASE: Duration = Duration::from_secs(5);

fn prewarm_enabled<R: Runtime, M: Manager<R>>(manager: &M) -> bool {
    manager.state::<Config>().read(|s| s.prewarm_on_hover)
}

fn cancel_prewarm_timer<R: Runtime, M: Manager<R>>(manager: &M) {
    state_of(manager).prewarm_generation.next();
    let timer = state_of(manager)
        .prewarm_timer
        .lock()
        .ok()
        .and_then(|mut t| t.take());
    if let Some(timer) = timer {
        timer.abort();
    }
}

/// 光标进入或离开任务栏右侧的托盘区。只能在主线程调用：创建窗口必须在主线程上，
/// 且不能在窗口过程内（WebView 创建期间会处理消息），因此由 `run_on_main_thread` 转发过来。
///
/// 进入时若没有窗口，停留设置的时间（`prewarm_delay_ms`）后在后台创建（不显示），点击托盘图标时即可直接显示；
/// 离开 5 秒后仍未打开则释放。常驻模式和智能模式计时内窗口本来就在，不受影响。
pub fn taskbar_hover<R: Runtime>(app: &AppHandle<R>, over: bool) {
    let state = state_of(app);
    state.over_taskbar.store(over, Ordering::SeqCst);
    if !over {
        if state.prewarmed.load(Ordering::SeqCst) {
            start_prewarm_timer(app);
        } else {
            cancel_prewarm_timer(app);
        }
        return;
    }
    cancel_prewarm_timer(app);
    if !prewarm_enabled(app) || main_window(app).is_some() {
        return;
    }
    let delay = app.state::<Config>().read(|s| s.prewarm_delay_ms);
    if delay == 0 {
        prewarm(app);
        return;
    }
    let handle = app.clone();
    let timer = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(u64::from(delay))).await;
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || prewarm(&app));
    });
    if let Ok(mut t) = state.prewarm_timer.lock() {
        *t = Some(timer);
    }
}

/// 光标在托盘区停留够久后创建预加载窗口。只能在主线程调用。
fn prewarm<R: Runtime>(app: &AppHandle<R>) {
    let state = state_of(app);
    // 等待期间可能已移出托盘区、打开了窗口或关闭了设置。
    if !state.over_taskbar.load(Ordering::SeqCst)
        || !prewarm_enabled(app)
        || main_window(app).is_some()
    {
        return;
    }
    match create(app) {
        Ok(_) => {
            state.prewarmed.store(true, Ordering::SeqCst);
            eprintln!("[window] 鼠标停在托盘区，预加载窗口");
        }
        Err(e) => eprintln!("[window] 预加载窗口失败：{e}"),
    }
}

fn start_prewarm_timer<R: Runtime>(app: &AppHandle<R>) {
    cancel_prewarm_timer(app);
    let generation = state_of(app).prewarm_generation.next();
    let app_ = app.clone();
    let timer = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PREWARM_RELEASE).await;
        // 与智能模式的释放一样转到主线程，见 `start_release_timer`。
        let handle = app_.clone();
        let _ = app_.run_on_main_thread(move || {
            let state = state_of(&handle);
            // 期间可能已打开窗口或回到任务栏，到期时再确认一次。
            let waiting_to_show = state.pending.lock().ok().is_some_and(|p| p.is_some());
            if state.prewarm_generation.is_current(generation)
                && !state.over_taskbar.load(Ordering::SeqCst)
                && !waiting_to_show
                && state.prewarmed.swap(false, Ordering::SeqCst)
                && let Some(window) = main_window(&handle)
                && !window.is_visible().unwrap_or(true)
            {
                eprintln!("[window] 鼠标离开托盘区 5 秒，释放预加载的窗口");
                release(&handle, &window);
            }
        });
    });
    if let Ok(mut t) = state_of(app).prewarm_timer.lock() {
        *t = Some(timer);
    }
}

/// 设置项 `prewarmOnHover` 关闭后，释放还没显示过的预加载窗口（窗口隐藏时）。
pub fn stop_prewarm<R: Runtime>(app: &AppHandle<R>) {
    cancel_prewarm_timer(app);
    let state = state_of(app);
    state.over_taskbar.store(false, Ordering::SeqCst);
    if state.prewarmed.swap(false, Ordering::SeqCst)
        && policy(app) != WindowPolicy::Resident
        && let Some(window) = main_window(app)
        && !window.is_visible().unwrap_or(true)
    {
        release(app, &window);
    }
}

/// 矩形（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn right(&self) -> f64 {
        self.x + self.width
    }

    fn bottom(&self) -> f64 {
        self.y + self.height
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

/// 主窗口中的面板（可见、可点击的部分）贴着窗口的哪条边，见 `fit_height`。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PanelAnchor {
    /// 任务栏在底部（或在左右两侧、托盘在下半部分）：窗口固定为最大高度，面板贴着窗口底边，
    /// 高度在页面里变化。
    Bottom,
    /// 任务栏在顶部（或在左右两侧、托盘在上半部分）：同上，面板贴着窗口顶边。
    Top,
    /// 第一次调整高度之前：还不知道贴着哪条边，面板占满窗口（此时窗口还没显示）。
    #[default]
    Fill,
}

/// `fit_window_height` 的结果。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowFit {
    pub anchor: PanelAnchor,
}

/// 打开窗口时任务栏已移到另一边，面板改贴另一条边（见 `refit`）。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "window://panel-anchor")]
pub struct PanelAnchorEvent {
    pub anchor: PanelAnchor,
}

/// 面板是否正在滑入。滑入时窗口会从光标下经过，期间前端屏蔽鼠标交互（点击、悬浮、滚轮）。
/// 收起时就置为 `true`，下次打开时从第一帧起就已屏蔽。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "window://entering")]
pub struct PanelEnteringEvent {
    pub entering: bool,
}

fn emit_entering<R: Runtime, M: Manager<R>>(manager: &M, entering: bool) {
    if let Err(e) = (PanelEnteringEvent { entering }).emit_to(manager.app_handle(), MAIN) {
        eprintln!("[window] 推送滑入状态失败：{e}");
    }
}

/// 主窗口中面板的状态。
#[derive(Debug, Clone, Copy, Default)]
struct Panel {
    anchor: PanelAnchor,
    /// 面板高度（物理像素）。
    height: u32,
}

/// 窗口中可见的部分（面板），相对窗口左上角，物理像素。滑入 / 滑出按它计算，
/// 窗口里透明的部分不算，否则面板要多走一大段才进出屏幕。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Visible {
    top: i32,
    width: i32,
    height: i32,
}

impl Visible {
    /// 整个窗口都可见（面板占满窗口）。
    fn whole(size: (i32, i32)) -> Self {
        Self {
            top: 0,
            width: size.0,
            height: size.1,
        }
    }
}

/// 由显示器区域与工作区的差异判断任务栏所在的边。自动隐藏的任务栏已在 `monitor_rects` 中
/// 留出厚度（见 `reserve_autohide_taskbar`）；仍没有差异时（取不到任务栏信息）默认为底部。
fn taskbar_edge(monitor: Rect, work_area: Rect) -> Edge {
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
fn popup_edge(direction: PopupDirection, monitor: Rect, work_area: Rect) -> Edge {
    match direction {
        PopupDirection::Auto => taskbar_edge(monitor, work_area),
        PopupDirection::FromBottom => Edge::Bottom,
        PopupDirection::FromTop => Edge::Top,
        PopupDirection::FromLeft => Edge::Left,
        PopupDirection::FromRight => Edge::Right,
    }
}

/// 位于 `pos` 的窗口沿 `edge` 方向移到可见部分 `visible` 刚好完全离开显示器时的左上角位置。
fn offscreen_position(edge: Edge, pos: (i32, i32), visible: Visible, monitor: Rect) -> (i32, i32) {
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
fn enter_start(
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

/// 按设置得出的弹出动画：所在的一侧，以及按样式和速度调整后的进入 / 退出动画。
struct Popup {
    edge: Edge,
    style: PopupStyle,
    enter: Motion,
    exit: Motion,
}

fn popup<R: Runtime, M: Manager<R>>(manager: &M, monitor: &tauri::Monitor) -> Popup {
    let (direction, style, speed) = manager
        .state::<Config>()
        .read(|s| (s.popup_direction, s.popup_style, s.popup_speed));
    let (screen, work_area) = monitor_rects(monitor);
    let enter = match style {
        PopupStyle::SlideFromEdge => animation::ENTER_FROM_EDGE,
        _ => animation::ENTER,
    };
    let factor = match style {
        PopupStyle::None => 0.0,
        _ => speed.duration_factor(),
    };
    Popup {
        edge: popup_edge(direction, screen, work_area),
        style,
        enter: enter.scaled(factor),
        exit: animation::EXIT.scaled(factor),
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

/// 开启了自动隐藏的任务栏所在的边和矩形（物理像素）；没有开启或取不到时为 `None`。
fn autohide_taskbar() -> Option<(Edge, Rect)> {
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

/// 任务栏自动隐藏时工作区等于整个显示器：在任务栏所在的边留出它的厚度，面板贴着弹出后的任务栏，
/// 不被它盖住，也能据此判断任务栏在哪条边。任务栏不在这台显示器上时不变。
fn reserve_autohide_taskbar(screen: Rect, work_area: Rect, taskbar: Option<(Edge, Rect)>) -> Rect {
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
pub fn position_near_tray(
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

fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(MAIN)
}

/// 设置中的深浅色对应的窗口主题。`None` 跟随系统。
/// 窗口主题同时决定 Mica 背景的深浅和网页的 `prefers-color-scheme`。
fn window_theme(mode: ThemeMode) -> Option<tauri::Theme> {
    match mode {
        ThemeMode::System => None,
        ThemeMode::Light => Some(tauri::Theme::Light),
        ThemeMode::Dark => Some(tauri::Theme::Dark),
    }
}

/// 设置变化后立即应用深浅色。
pub fn apply_theme<R: Runtime>(window: &WebviewWindow<R>) {
    let mode = window.state::<Config>().read(|s| s.theme);
    if let Err(e) = window.set_theme(window_theme(mode)) {
        eprintln!("[window] 切换深浅色失败：{e}");
    }
}

/// WebView2 启动参数。设置后会替换 wry 的默认参数，因此要把默认参数一并带上。
fn browser_args(hardware_acceleration: bool) -> String {
    // wry 的默认参数：去掉选中文字时的迷你菜单和 SmartScreen。
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    if !hardware_acceleration {
        // GPU 进程从约 82 MB 降到约 14 MB，Mica 背景和动画不受影响。
        args.push_str(" --disable-gpu");
    }
    args
}

/// 本次运行使用的 WebView2 启动参数。所有窗口必须相同，才能共用同一个浏览器进程；
/// 硬件加速设置在首次创建窗口时读取，修改后重启程序才生效。
fn browser_args_for<R: Runtime>(app: &AppHandle<R>) -> String {
    let hardware_acceleration = *app
        .state::<WindowState>()
        .hardware_acceleration
        .get_or_init(|| app.state::<Config>().read(|s| s.hardware_acceleration));
    browser_args(hardware_acceleration)
}

/// 设置中的深浅色对应的窗口主题，新建窗口时使用。
fn theme_for<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::Theme> {
    window_theme(app.state::<Config>().read(|s| s.theme))
}

/// `tauri.conf.json` 中主窗口的配置，也是设置窗口和详情浮窗的模板。
fn main_config<R: Runtime>(app: &AppHandle<R>) -> WindowConfig {
    app.config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .expect("tauri.conf.json 中缺少主窗口配置")
        .clone()
}

/// 以主窗口的配置为模板创建设置窗口、详情浮窗（初始隐藏）：无边框、Mica 背景（主窗口创建时去掉了 Mica，
/// 这里保留）、不在任务栏显示，装上与主窗口相同的右键菜单（复制文字、复制路径等）。
/// WebView2 启动参数必须与主窗口一致，否则两者无法共用浏览器进程，创建会失败。
/// `configure` 在此基础上再调整配置，`script` 为页面的初始化脚本。
pub(crate) fn create_companion<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    title: &str,
    (width, height): (f64, f64),
    configure: impl FnOnce(&mut WindowConfig),
    script: Option<String>,
) -> tauri::Result<WebviewWindow<R>> {
    let mut config = main_config(app);
    config.label = label.into();
    config.title = title.into();
    config.width = width;
    config.height = height;
    config.min_width = None;
    config.max_width = None;
    config.visible = false;
    configure(&mut config);
    let mut builder = WebviewWindowBuilder::from_config(app, &config)?
        .additional_browser_args(&browser_args_for(app))
        .theme(theme_for(app));
    if let Some(script) = script {
        builder = builder.initialization_script(script);
    }
    let window = builder.build()?;
    let _ = window.with_webview(move |webview| {
        crate::context_menu::install(&webview.controller(), &webview.environment())
    });
    Ok(window)
}

/// 按 `tauri.conf.json` 中的配置创建主窗口（初始隐藏）。
fn create<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let mut config = main_config(app);
    mark_open(app, "开始创建窗口");
    state_of(app).loading.store(true, Ordering::SeqCst);
    // 主窗口大部分是透明的（只有面板可见，见 `fit_height`）：不用 Mica 和系统阴影，
    // 它们会铺满整个窗口，面板的底色、圆角和边框由页面自己画。
    // 设置窗口和详情浮窗以主窗口配置为模板创建，读的是原配置，仍有 Mica 和阴影。
    config.window_effects = None;
    config.shadow = false;
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .additional_browser_args(&browser_args_for(app))
        .theme(theme_for(app))
        .initialization_script(initial_state_script(app))
        .build()?;
    // 包含启动 WebView2 浏览器进程和创建控件。
    mark_open(app, "WebView 创建完成");
    disable_system_transitions(&window);
    suppress_caption_paint(&window);
    // 窗口被释放后重建时，恢复当前的固定方式（配置中默认置顶）。
    let _ = window.set_always_on_top(pin_mode(app).always_on_top());
    let handle = app.clone();
    let _ = window.with_webview(move |webview| {
        let controller = webview.controller();
        crate::context_menu::install(&controller, &webview.environment());
        watch_process_failed(&controller, handle);
    });
    Ok(window)
}

/// WebView2 的浏览器进程或页面渲染进程退出、页面无响应时，销毁主窗口，下次打开时重建。
/// GPU 等辅助进程退出时 WebView2 会自行恢复，不处理。
fn watch_process_failed<R: Runtime>(controller: &ICoreWebView2Controller, app: AppHandle<R>) {
    let result = (|| -> windows_core::Result<()> {
        let webview = unsafe { controller.CoreWebView2()? };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            unsafe { args.ProcessFailedKind(&mut kind)? };
            let fatal = [
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
            ];
            if fatal.contains(&kind) {
                eprintln!("[window] WebView2 进程出错（类型 {}），销毁主窗口", kind.0);
                // 不在它自己的事件回调里销毁窗口，转到异步任务中进行。
                let app = app.clone();
                tauri::async_runtime::spawn(async move { discard(&app) });
            }
            Ok(())
        }));
        let mut token = 0i64;
        unsafe { webview.add_ProcessFailed(&handler, &mut token) }
    })();
    if let Err(e) = result {
        eprintln!("[window] 无法监听 WebView2 进程出错：{e}");
    }
}

/// 打开请求在设置的超时（`load_timeout_seconds`）内没等到 `ready`（页面加载失败、脚本出错等）时
/// 销毁主窗口，下次打开时重建。否则 `pending` 一直留着，托盘和快捷键都打不开窗口，只能重启程序。
fn watch_loading<R: Runtime>(app: &AppHandle<R>, requested_at: Instant) {
    let seconds = app.state::<Config>().read(|s| s.load_timeout_seconds);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(u64::from(seconds))).await;
        let expired = state_of(&app)
            .pending
            .lock()
            .ok()
            .is_some_and(|p| p.as_ref().is_some_and(|p| p.requested_at == requested_at));
        if expired {
            eprintln!("[window] 打开窗口超过 {seconds} 秒仍未加载完成，销毁主窗口");
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || reload(&handle, requested_at));
        }
    });
}

/// 打开请求加载超时：销毁主窗口，重建一次继续打开（不用再点一次）；重建后仍超时就不再重建。
/// 只能在主线程调用。
fn reload<R: Runtime>(app: &AppHandle<R>, requested_at: Instant) {
    let state = state_of(app);
    // 超时后到这里之间可能已加载完成并显示。
    let Some((tray, retried)) = state.pending.lock().ok().and_then(|p| {
        p.as_ref()
            .filter(|p| p.requested_at == requested_at)
            .map(|p| (p.tray, p.retried))
    }) else {
        return;
    };
    let had_window = main_window(app).is_some();
    discard(app);
    if retried {
        return;
    }
    eprintln!("[window] 重新创建窗口继续打开");
    if let Ok(mut timing) = state.open_timing.lock() {
        *timing = Some(OpenTiming::new(requested_at));
    }
    if let Ok(mut pending) = state.pending.lock() {
        *pending = Some(Pending {
            tray,
            requested_at,
            retried: true,
        });
    }
    if had_window {
        // 销毁完成后由 `destroyed` 创建。
        state.releasing.store(true, Ordering::SeqCst);
    } else {
        create_pending(app, requested_at);
    }
}

/// 为 `pending` 中的打开请求创建窗口，等 `ready` 显示。
fn create_pending<R: Runtime>(app: &AppHandle<R>, requested_at: Instant) {
    // 从创建完成后开始计时：创建包含启动 WebView2 浏览器进程，开机后第一次可能较慢。
    match create(app) {
        Ok(_) => watch_loading(app, requested_at),
        Err(e) => {
            eprintln!("[window] 创建窗口失败：{e}");
            if let Ok(mut pending) = state_of(app).pending.lock() {
                *pending = None;
            }
        }
    }
}

/// 释放主窗口（智能模式到期、预加载到期、省内存模式收起）。只能在主线程调用，见 `releasing`。
fn release<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) {
    let state = state_of(app);
    state.releasing.store(true, Ordering::SeqCst);
    if window.destroy().is_err() {
        state.releasing.store(false, Ordering::SeqCst);
    }
}

/// 主窗口销毁完成。释放期间有打开请求时重新创建窗口：窗口事件回调里不能创建 WebView，
/// 转到主线程队列中进行，在那之前 `releasing` 保持为 `true`，期间的打开请求仍只记在 `pending` 中。
fn destroyed<R: Runtime>(app: &AppHandle<R>) {
    let state = state_of(app);
    if !state.releasing.load(Ordering::SeqCst) {
        return;
    }
    let requested_at = state
        .pending
        .lock()
        .ok()
        .and_then(|p| p.as_ref().map(|p| p.requested_at));
    let Some(requested_at) = requested_at else {
        state.releasing.store(false, Ordering::SeqCst);
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        state_of(&handle).releasing.store(false, Ordering::SeqCst);
        create_pending(&handle, requested_at);
    });
}

/// 销毁出问题的主窗口并清除加载和打开状态，下次打开时重建。
fn discard<R: Runtime>(app: &AppHandle<R>) {
    let state = state_of(app);
    if let Ok(mut pending) = state.pending.lock() {
        *pending = None;
    }
    if let Ok(mut timing) = state.open_timing.lock() {
        *timing = None;
    }
    state.loading.store(false, Ordering::SeqCst);
    cancel_hide_animation(app);
    crate::details::destroy(app);
    crate::settings_window::destroy(app);
    if let Some(window) = main_window(app) {
        let _ = window.destroy();
    }
}

/// 等待音频快照的上限。音频线程通常 1 ms 内回复；忙时不拖慢窗口创建，改由前端自行读取。
const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(50);

/// 页面脚本运行前注入的初始数据：音频快照和设置。前端首次渲染就能显示完整列表，
/// 不必先显示骨架屏、等读取完成再换成列表（窗口高度也因此不再变化）。见 `src/lib/initial-state.ts`。
/// 快照在创建窗口时读取，到前端订阅事件之间的变化由前端订阅后重新读取一次补上。
fn initial_state_script<R: Runtime>(app: &AppHandle<R>) -> String {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct InitialState {
        snapshot: Option<AudioSnapshot>,
        settings: Settings,
        defaults: Settings,
    }
    // 主线程上同步等待；在异步运行时的线程上不能 block_on，此时跳过快照。
    let snapshot = tokio::runtime::Handle::try_current()
        .is_err()
        .then(|| {
            let audio = app.state::<AudioService>();
            // 计时器必须在运行时内创建，因此放进 async 块，不能作为 block_on 的参数直接构造。
            tauri::async_runtime::block_on(async {
                tokio::time::timeout(SNAPSHOT_TIMEOUT, audio.request(Command::Snapshot)).await
            })
        })
        .and_then(|result| result.ok()?.ok())
        // 没有设备的快照（如程序刚启动、音频线程还没打开设备）不注入，免得先显示“没有设备”。
        .filter(|snapshot| snapshot.device.is_some())
        .map(|snapshot| {
            app.state::<crate::debug_virtual::Virtual>()
                .decorate(snapshot)
        });
    let state = InitialState {
        snapshot,
        settings: app.state::<Config>().get(),
        defaults: Settings::default(),
    };
    match serde_json::to_string(&state) {
        Ok(json) => format!("window.__INITIAL_STATE__ = {json};"),
        Err(e) => {
            eprintln!("[window] 序列化初始数据失败：{e}");
            String::new()
        }
    }
}

/// 关闭 Windows 自带的窗口显示 / 隐藏过渡动画（淡入淡出、缩放），
/// 否则它会叠加在自定义的滑入 / 滑出动画之后，出现“残影”。
fn disable_system_transitions<R: Runtime>(window: &WebviewWindow<R>) {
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
fn suppress_caption_paint<R: Runtime>(window: &WebviewWindow<R>) {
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

/// 启动时调用：常驻模式下预先创建窗口，首次打开也能立即显示。智能模式不预先创建（不打开就不会开始
/// 释放计时，窗口会一直占着内存），首次打开靠悬停托盘区预加载。
/// `show` 为 `true` 时（显示快速入门、需要询问开机自启）创建后立即在托盘位置 `tray` 附近显示。
pub fn init<R: Runtime>(app: &AppHandle<R>, show: bool, tray: Option<Rect>) -> tauri::Result<()> {
    let policy = policy(app);
    eprintln!("[window] 运行模式：{policy:?}");
    if show {
        app.state::<WindowState>()
            .hold_open
            .store(true, Ordering::SeqCst);
        // 等前端渲染完成后由 `ready` 显示。
        let requested_at = Instant::now();
        if let Ok(mut pending) = app.state::<WindowState>().pending.lock() {
            *pending = Some(Pending {
                tray,
                requested_at,
                retried: false,
            });
        }
        create(app)?;
        watch_loading(app, requested_at);
    } else if policy == WindowPolicy::Resident {
        create(app)?;
    }
    Ok(())
}

/// 在托盘图标附近显示窗口；`tray` 为 `None` 时（取不到托盘位置）使用上次的托盘位置。
pub fn show<R: Runtime>(app: &AppHandle<R>, tray: Option<Rect>) {
    let requested_at = Instant::now();
    cancel_release_timer(app);
    cancel_prewarm_timer(app);
    cancel_hide_animation(app);
    // 打开后不再算作预加载窗口，之后按运行模式处理。
    let prewarmed = state_of(app).prewarmed.swap(false, Ordering::SeqCst);
    // 窗口正在释放（销毁还没完成）：记下请求，销毁完成后重新创建（见 `destroyed`）。
    if state_of(app).releasing.load(Ordering::SeqCst) {
        if let Ok(mut pending) = state_of(app).pending.lock() {
            match pending.as_mut() {
                Some(pending) => pending.tray = tray.or(pending.tray),
                None => {
                    *pending = Some(Pending {
                        tray,
                        requested_at,
                        retried: false,
                    });
                    if let Ok(mut timing) = state_of(app).open_timing.lock() {
                        *timing = Some(OpenTiming::new(requested_at));
                    }
                }
            }
        }
        return;
    }
    match main_window(app) {
        Some(window) => {
            // 窗口正在创建、尚未渲染完成时，等 `ready` 统一显示。
            let state = app.state::<WindowState>();
            if let Ok(mut pending) = state.pending.lock() {
                if let Some(pending) = pending.as_mut() {
                    pending.tray = tray.or(pending.tray);
                    return;
                }
                // 预加载的窗口还在加载（鼠标移到任务栏后很快就点击了）。
                if state.loading.load(Ordering::SeqCst) {
                    *pending = Some(Pending {
                        tray,
                        requested_at,
                        retried: false,
                    });
                    if let Ok(mut timing) = state.open_timing.lock() {
                        *timing = Some(OpenTiming::new(requested_at));
                    }
                    watch_loading(app, requested_at);
                    return;
                }
            }
            if prewarmed {
                eprintln!("[window] 使用预加载的窗口");
            }
            present(&window, tray);
            eprintln!(
                "[window] 打开耗时 {:?}（窗口已存在）",
                requested_at.elapsed()
            );
        }
        None => {
            if let Ok(mut timing) = state_of(app).open_timing.lock() {
                *timing = Some(OpenTiming::new(requested_at));
            }
            if let Ok(mut pending) = app.state::<WindowState>().pending.lock() {
                *pending = Some(Pending {
                    tray,
                    requested_at,
                    retried: false,
                });
            }
            create_pending(app, requested_at);
        }
    }
}

/// 前端首次渲染完成后调用。若窗口是为了打开而新建的，此时再显示。
pub fn ready<R: Runtime>(app: &AppHandle<R>) {
    state_of(app).loading.store(false, Ordering::SeqCst);
    let pending = app
        .state::<WindowState>()
        .pending
        .lock()
        .ok()
        .and_then(|mut p| p.take());
    if let (Some(pending), Some(window)) = (pending, main_window(app)) {
        mark_open(app, "窗口开始显示（滑入）");
        present(&window, pending.tray);
        // 快捷键“打开设置”时主窗口还在创建，此时才能按它的位置打开设置窗口。
        // 本函数在同步命令中执行，创建窗口要转到异步线程，否则 WebView 无法完成创建、程序卡死。
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            crate::settings_window::open_requested(&app);
        });
        eprintln!(
            "[window] 打开耗时 {:?}（新建窗口）",
            pending.requested_at.elapsed()
        );
    }
}

fn state_of<R: Runtime, M: Manager<R>>(manager: &M) -> tauri::State<'_, WindowState> {
    manager.state::<WindowState>()
}

/// 正在为打开而新建窗口时，记下一个时间点。
fn mark_open<R: Runtime, M: Manager<R>>(manager: &M, name: &str) {
    if let Ok(mut timing) = state_of(manager).open_timing.lock()
        && let Some(timing) = timing.as_mut()
    {
        timing.mark(name);
    }
}

/// 前端报告新建窗口内容就绪：合并前端的时间点，输出分段耗时。
/// 不是为打开而新建的窗口（如启动时预先创建）没有计时，忽略。
pub fn report_open_timing<R: Runtime>(app: &AppHandle<R>, marks: &[TimingMark]) {
    let timing = state_of(app)
        .open_timing
        .lock()
        .ok()
        .and_then(|mut t| t.take());
    if let Some(mut timing) = timing {
        for mark in marks {
            timing.mark_epoch(mark);
        }
        eprintln!("{}", timing.summary());
    }
}

fn present<R: Runtime>(window: &WebviewWindow<R>, tray: Option<Rect>) {
    let tray = remember_tray(window, tray);
    refit(window, tray);
    let tray_monitor = match tray.map(|tray| tray_monitor(window, tray)) {
        Some(Ok(monitor)) => monitor,
        Some(Err(e)) => {
            eprintln!("[window] 定位失败：{e}");
            None
        }
        None => None,
    };
    // 外框尺寸为 `size` 时贴近托盘的位置。滑入期间高度可能变化，每帧按最新尺寸重新计算。
    let layout = tray.zip(tray_monitor.as_ref()).map(|(tray, monitor)| {
        let (screen, work_area) = monitor_rects(monitor);
        (tray, screen, work_area, monitor.scale_factor())
    });
    let place = move |size: PhysicalSize<u32>| {
        layout.map(|(tray, screen, work_area, scale)| {
            let (x, y) = position_near_tray(
                tray,
                size.width.into(),
                size.height.into(),
                screen,
                work_area,
                scale,
            );
            PhysicalPosition::new(x.round() as i32, y.round() as i32)
        })
    };
    let size = window.outer_size().unwrap_or_default();
    // 用计算出的目标位置，而不是移动后再读回：非主线程上 set_position 是异步的，读回可能是旧值。
    let (Some(target), Ok(hwnd)) = (
        place(size).or_else(|| window.outer_position().ok()),
        window.hwnd(),
    ) else {
        set_webview_visible(window, true);
        let _ = window.show();
        let _ = window.set_focus();
        emit_entering(window, false);
        return;
    };
    let hwnd = hwnd.0 as isize;
    let monitor = tray_monitor.or_else(|| window.current_monitor().ok().flatten());
    let (start, enter) = match &monitor {
        Some(monitor) => {
            let popup = popup(window, monitor);
            let start = enter_start(
                popup.style,
                popup.edge,
                (target.x, target.y),
                visible_part(window, size),
                monitor_rects(monitor).0,
                slide_distance(monitor.scale_factor()),
            );
            (start, popup.enter)
        }
        None => ((target.x, target.y), animation::ENTER.instant()),
    };

    // 先放到滑入的起点再显示，然后滑到目标位置。
    emit_entering(window, true);
    let _ = window.set_position(PhysicalPosition::new(start.0, start.1));
    set_webview_visible(window, true);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();

    // 滑入动画只移动相对目标位置的偏移，目标位置本身随尺寸变化。
    let offset = (start.0 - target.x, start.1 - target.y);
    let bounds = move |size: PhysicalSize<u32>, progress: f64| {
        let base = place(size).unwrap_or(target);
        set_bounds(
            hwnd,
            base.x + animation::lerp(offset.0, 0, progress),
            base.y + animation::lerp(offset.1, 0, progress),
            size.width as i32,
            size.height as i32,
        );
    };

    let state = window.state::<WindowState>();
    let generation = state.animation.next();
    if let Ok(mut enter_size) = state.enter_size.lock() {
        *enter_size = Some(size);
    }
    state.entering.store(true, Ordering::SeqCst);
    let window = window.clone();
    std::thread::spawn(move || {
        let state = window.state::<WindowState>();
        let current_size = || {
            state
                .enter_size
                .lock()
                .ok()
                .and_then(|s| *s)
                .unwrap_or(size)
        };
        let completed = animation::run(
            enter,
            fps(&window.as_ref().window()),
            || state.animation.is_current(generation),
            |progress| bounds(current_size(), progress),
        );
        // 被新的动画取消时不修正位置，交给新动画处理。
        if !completed {
            return;
        }
        // 持有锁直到结束：此后的尺寸变化不再交给滑入动画，由 `fit_height` 直接设置，不会丢失。
        let Ok(mut enter_size) = state.enter_size.lock() else {
            return;
        };
        if state.animation.is_current(generation) {
            bounds(enter_size.take().unwrap_or(size), 1.0);
            state.entering.store(false, Ordering::SeqCst);
            emit_entering(&window, false);
        }
    });
}

/// 轻微滑入的距离（物理像素）：一小段，避免窗口从屏幕边缘整段飞入。
fn slide_distance(scale: f64) -> i32 {
    (24.0 * scale).round() as i32
}

/// 记录新的托盘位置；没有新位置时返回上次记录的位置。
fn remember_tray<R: Runtime, M: Manager<R>>(manager: &M, tray: Option<Rect>) -> Option<Rect> {
    let state = manager.state::<WindowState>();
    let mut last = state.last_tray.lock().ok()?;
    if tray.is_some() {
        *last = tray;
    }
    *last
}

fn cancel_hide_animation<R: Runtime, M: Manager<R>>(manager: &M) {
    let state = manager.state::<WindowState>();
    state.animation.next();
    state.hiding.store(false, Ordering::SeqCst);
    state.entering.store(false, Ordering::SeqCst);
}

/// 隐藏窗口：先向弹出方向所在的一侧滑出屏幕，再按运行模式隐藏或释放。
fn hide<R: Runtime>(window: &tauri::Window<R>) {
    let state = window.state::<WindowState>();
    if state.hiding.swap(true, Ordering::SeqCst) {
        return;
    }
    // 详情浮窗随主窗口一起消失，并释放它的内存。
    crate::details::destroy(window);
    // 设置窗口也一起关闭（托盘图标、快捷键收起主窗口时）。
    crate::settings_window::destroy(window);
    // 也会取消进行中的滑入动画和等待中的可见区域缩小。
    let generation = state.animation.next();
    state.entering.store(false, Ordering::SeqCst);
    state.resize.next();
    // 收起时就屏蔽交互：滑出期间不再响应，下次打开时也从第一帧起就已屏蔽。
    emit_entering(window, true);
    let window = window.clone();
    // 动画逐帧 sleep，放在独立线程，不阻塞事件循环。
    std::thread::spawn(move || {
        let origin = window.outer_position().ok();
        let monitor = window.current_monitor().ok().flatten();
        let size = window.outer_size().ok();
        let completed = match (origin, monitor, size) {
            (Some(origin), Some(monitor), Some(size)) => {
                let popup = popup(&window, &monitor);
                let to = offscreen_position(
                    popup.edge,
                    (origin.x, origin.y),
                    visible_part(&window, size),
                    monitor_rects(&monitor).0,
                );
                let state = window.state::<WindowState>();
                animation::slide(
                    popup.exit,
                    fps(&window),
                    (origin.x, origin.y),
                    to,
                    || state.animation.is_current(generation),
                    |x, y| {
                        let _ = window.set_position(PhysicalPosition::new(x, y));
                    },
                )
            }
            // 取不到位置时跳过动画，直接隐藏。
            _ => true,
        };
        if !completed {
            return;
        }
        let state = window.state::<WindowState>();
        if !state.animation.is_current(generation) {
            return;
        }
        let destroyed = finish_hide(&window);
        // 没有托盘位置可用于下次定位时，把窗口移回原位，避免下次从屏幕外出现。
        // 有托盘位置时不移动：下次打开会重新定位，也避免任何隐藏过渡在原位出现残影。
        let has_tray = state.last_tray.lock().ok().is_some_and(|t| t.is_some());
        if !destroyed
            && !has_tray
            && let Some(origin) = origin
        {
            let _ = window.set_position(origin);
        }
        state.hiding.store(false, Ordering::SeqCst);
    });
}

/// 设置页预览弹出动画：主窗口按当前设置滑出屏幕，停一下再滑入，焦点交回设置窗口。
/// 不走 `hide`：那样会关闭设置窗口、按运行模式释放主窗口。期间任何真正的打开 / 收起都会取消预览。
pub fn preview_popup<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = main_window(app) else {
        return;
    };
    let state = state_of(app);
    if !window.is_visible().unwrap_or(false) || state.hiding.load(Ordering::SeqCst) {
        return;
    }
    let generation = state.animation.next();
    state.entering.store(false, Ordering::SeqCst);
    state.resize.next();
    let app = app.clone();
    std::thread::spawn(move || {
        let state = state_of(&app);
        let (Ok(origin), Ok(Some(monitor)), Ok(size)) = (
            window.outer_position(),
            window.current_monitor(),
            window.outer_size(),
        ) else {
            return;
        };
        let popup = popup(&window, &monitor);
        let to = offscreen_position(
            popup.edge,
            (origin.x, origin.y),
            visible_part(&window, size),
            monitor_rects(&monitor).0,
        );
        let completed = animation::slide(
            popup.exit,
            fps(&window.as_ref().window()),
            (origin.x, origin.y),
            to,
            || state.animation.is_current(generation),
            |x, y| {
                let _ = window.set_position(PhysicalPosition::new(x, y));
            },
        );
        if !completed || !state.animation.is_current(generation) {
            return;
        }
        let _ = window.hide();
        // 没有托盘位置时 `present` 按当前位置弹出，先移回原位。
        let _ = window.set_position(origin);
        // 停一下再滑入，看清楚是从哪里进来的。
        std::thread::sleep(Duration::from_millis(400));
        if !state.animation.is_current(generation) {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if !state_of(&handle).animation.is_current(generation) {
                return;
            }
            present(&window, None);
            if let Some(settings) = handle.get_webview_window(crate::settings_window::LABEL) {
                let _ = settings.set_focus();
            }
        });
    });
}

/// 告诉 WebView2 页面是否可见。只隐藏窗口时 WebView2 不知道，页面仍按可见每帧渲染（动画、
/// 布局照常跑，后台一直占 CPU 和 GPU）；设为不可见后按后台页面处理，动画循环和渲染都暂停。
/// 与 `show` / `hide` 一样经事件循环按顺序执行，在 `show` 之前调用，第一帧就按可见渲染。
fn set_webview_visible<R: Runtime>(window: &WebviewWindow<R>, visible: bool) {
    let _ = window.with_webview(move |webview| {
        if let Err(e) = unsafe { webview.controller().SetIsVisible(visible) } {
            eprintln!("[window] 无法设置 WebView2 可见性：{e}");
        }
    });
}

/// 按运行模式隐藏或释放窗口，返回窗口是否已销毁。
fn finish_hide<R: Runtime>(window: &tauri::Window<R>) -> bool {
    if let Some(webview) = window.get_webview_window(window.label()) {
        set_webview_visible(&webview, false);
    }
    match policy(window) {
        WindowPolicy::Resident => {
            let _ = window.hide();
            false
        }
        // 光标还在任务栏上（如点击托盘图标关闭）时可能马上再打开：先保留为预加载窗口，
        // 移出任务栏 5 秒后再释放。
        WindowPolicy::Silent
            if prewarm_enabled(window) && state_of(window).over_taskbar.load(Ordering::SeqCst) =>
        {
            let _ = window.hide();
            state_of(window).prewarmed.store(true, Ordering::SeqCst);
            false
        }
        // 销毁转到主线程，经 `release`：这里在滑出线程上，直接销毁的话，销毁完成前点开的那一下会丢掉。
        // 到主线程时窗口已被重新打开就不销毁。
        WindowPolicy::Silent => {
            let _ = window.hide();
            let app = window.app_handle().clone();
            let _ = window.run_on_main_thread(move || {
                if let Some(window) = main_window(&app)
                    && !window.is_visible().unwrap_or(true)
                {
                    release(&app, &window);
                }
            });
            true
        }
        WindowPolicy::Smart => {
            let _ = window.hide();
            start_release_timer(window);
            false
        }
    }
}

/// 窗口最小高度的下限（逻辑像素）：再矮就放不下标题栏和总音量。
const MIN_HEIGHT: f64 = 160.0;

/// 设置中的窗口最小高度、最大高度（都是占屏幕高度的百分比）。
fn height_limits<R: Runtime, M: Manager<R>>(manager: &M) -> (u32, u32) {
    manager
        .state::<Config>()
        .read(|s| (s.window_min_height_percent, s.window_max_height_percent))
}

/// 根据内容高度计算窗口高度（物理像素）：不低于最小高度，不超过最大高度，也不超出工作区
/// （留出与任务栏的间距）。`limits` 为设置中的最小高度、最大高度（占屏幕高度的百分比）；
/// 最小高度另有 `MIN_HEIGHT` 的下限，比最大高度还高时以最大高度为准。
pub fn fitted_height(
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
fn panel_anchor(taskbar: Edge, tray: Option<Rect>, work_area: Rect) -> PanelAnchor {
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

/// 按显示器上当前的任务栏位置和托盘位置，面板应贴着的边。
fn current_anchor(tray: Option<Rect>, monitor: &tauri::Monitor) -> PanelAnchor {
    let (screen, work_area) = monitor_rects(monitor);
    panel_anchor(taskbar_edge(screen, work_area), tray, work_area)
}

/// 打开窗口前、显示器的缩放变化后调用：按上次的内容高度重新调整面板、窗口和可见区域，面板改贴
/// 另一条边时通知前端。
///
/// 内容高度没变时前端不会再报告高度，而窗口高度和可见区域是按当时的显示器大小、缩放换算成物理像素的：
/// 分辨率、缩放变了，或托盘到了另一台显示器上，旧的像素值就不对了。缩放变大时页面跟着放大，可见区域
/// 还是原来的像素数，面板下半截会被裁掉（直角、没有滚动条）。任务栏移到另一边后面板也要改贴另一条边。
fn refit<R: Runtime>(window: &WebviewWindow<R>, tray: Option<Rect>) {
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

fn try_fit_height<R: Runtime>(window: &WebviewWindow<R>, content: f64) -> tauri::Result<WindowFit> {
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

/// 把窗口的可见区域设为面板所在的矩形（窗口坐标，物理像素），区域以外不显示，鼠标点击穿透到下面的窗口。
/// 多留 1 px：页面里的面板高度按逻辑像素取整，换算后可能比这里多出不到 1 px，免得裁掉面板边框。
fn set_panel_region(hwnd: isize, panel: Panel, width: u32, window_height: u32) {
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

/// 窗口中可见的部分：面板模式下为面板所在的一段，否则为整个窗口。`size` 为窗口外框尺寸。
fn visible_part<R: Runtime, M: Manager<R>>(manager: &M, size: PhysicalSize<u32>) -> Visible {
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

fn try_apply_width<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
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
fn resize_near_tray<R: Runtime>(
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

/// 同时设置窗口外框的位置和尺寸（物理像素）。异步投递给窗口所在线程，不等待它处理。
fn set_bounds(hwnd: isize, x: i32, y: i32, width: i32, height: i32) {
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

/// 托盘图标所在的显示器，取不到时为主显示器。
fn tray_monitor<R: Runtime>(
    window: &WebviewWindow<R>,
    tray: Rect,
) -> tauri::Result<Option<tauri::Monitor>> {
    Ok(window
        .monitor_from_point(tray.x + tray.width / 2.0, tray.y + tray.height / 2.0)?
        .or(window.primary_monitor()?))
}

/// 计算外框尺寸为 `size` 的窗口贴近托盘时的左上角位置；取不到显示器信息时返回 `None`。
fn target_near_tray<R: Runtime>(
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

pub fn pin_mode<R: Runtime, M: Manager<R>>(manager: &M) -> PinMode {
    manager
        .state::<WindowState>()
        .pin
        .lock()
        .map(|p| *p)
        .unwrap_or_default()
}

pub fn set_pin_mode<R: Runtime>(window: &WebviewWindow<R>, mode: PinMode) {
    if let Ok(mut pin) = window.state::<WindowState>().pin.lock() {
        *pin = mode;
    }
    // 设置窗口打开期间主窗口始终置顶，关闭设置窗口时再按固定方式恢复。
    let on_top = mode.always_on_top() || crate::settings_window::is_open(window);
    if let Err(e) = window.set_always_on_top(on_top) {
        eprintln!("[window] 设置置顶失败：{e}");
    }
}

/// 已关闭快速入门或回答了开机自启的询问，窗口恢复失焦自动隐藏。
pub fn release_hold<R: Runtime, M: Manager<R>>(manager: &M) {
    manager
        .state::<WindowState>()
        .hold_open
        .store(false, Ordering::SeqCst);
}

/// 托盘左键按下：记下窗口此时是否打开着。按下时任务栏获得焦点，窗口随即失焦隐藏，
/// 松开时再看窗口状态就分不清这次点击是要关闭还是打开。
pub fn tray_pressed<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<WindowState>();
    let visible = main_window(app).is_some_and(|w| w.is_visible().unwrap_or(false))
        && !state.hiding.load(Ordering::SeqCst);
    // 失焦事件可能先于按下事件到达：刚因失焦开始隐藏的，也算按下时打开着。
    let just_blurred = state
        .hidden_at
        .lock()
        .ok()
        .and_then(|t| *t)
        .is_some_and(|t| t.elapsed() < REOPEN_GUARD);
    if let Ok(mut open) = state.open_at_press.lock() {
        *open = Some(visible || just_blurred);
    }
}

/// 托盘左键点击（松开）：按下时窗口打开着则关闭，否则在托盘附近显示。
pub fn toggle<R: Runtime>(app: &AppHandle<R>, tray: Rect) {
    let open_at_press = app
        .state::<WindowState>()
        .open_at_press
        .lock()
        .ok()
        .and_then(|mut t| t.take());
    if let Some(open) = open_at_press {
        let hiding = app.state::<WindowState>().hiding.load(Ordering::SeqCst);
        match main_window(app) {
            // 按下时已因失焦开始隐藏的，不需要再处理。
            Some(window) if open => {
                if window.is_visible().unwrap_or(false) && !hiding {
                    hide(&window.as_ref().window());
                }
            }
            _ if !open => show(app, Some(tray)),
            _ => {}
        }
        return;
    }
    // 没有收到按下事件时，按失焦隐藏的时间判断。
    let just_hidden = app
        .state::<WindowState>()
        .hidden_at
        .lock()
        .ok()
        .and_then(|mut t| t.take())
        .is_some_and(|t| t.elapsed() < REOPEN_GUARD);

    let hiding = app.state::<WindowState>().hiding.load(Ordering::SeqCst);
    match main_window(app) {
        // 滑出动画期间窗口仍可见，此时的点击视为“关闭”的延续，不重新打开。
        Some(_) if hiding => {}
        Some(window) if window.is_visible().unwrap_or(false) => hide(&window.as_ref().window()),
        _ if !just_hidden => show(app, Some(tray)),
        _ => {}
    }
}

/// 快捷键“打开 / 收起窗口”：窗口打开着（且不在滑出中）就收起，否则在托盘附近打开。
pub fn toggle_visible<R: Runtime>(app: &AppHandle<R>, tray: Option<Rect>) {
    let hiding = state_of(app).hiding.load(Ordering::SeqCst);
    match main_window(app) {
        Some(window) if window.is_visible().unwrap_or(false) && !hiding => {
            hide(&window.as_ref().window())
        }
        _ => show(app, tray),
    }
}

/// 主窗口里按 Esc：收起主窗口（不在滑出中时）。
pub fn hide_main<R: Runtime>(app: &AppHandle<R>) {
    let hiding = state_of(app).hiding.load(Ordering::SeqCst);
    if let Some(window) = main_window(app)
        && window.is_visible().unwrap_or(false)
        && !hiding
    {
        hide(&window.as_ref().window());
    }
}

/// 打开设置窗口（设置按钮、快捷键）：主窗口没打开时先打开它，设置窗口放在它旁边。
pub fn open_settings<R: Runtime>(app: &AppHandle<R>, tray: Option<Rect>) {
    let hiding = state_of(app).hiding.load(Ordering::SeqCst);
    let visible = main_window(app).is_some_and(|w| w.is_visible().unwrap_or(false));
    if visible && !hiding {
        crate::settings_window::open(app);
        return;
    }
    // 主窗口显示后再按它的位置打开（新建窗口时在 `ready` 中）。
    crate::settings_window::request();
    show(app, tray);
    crate::settings_window::open_requested(app);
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

/// 失焦自动隐藏；关闭请求（如 Alt+F4）改为隐藏，程序继续在托盘运行。
///
/// 主窗口、详情浮窗和设置窗口算作一个整体：点击浮窗（WebView2 会激活它）或在这几个窗口之间点来点去时，
/// 焦点只是在它们之间切换，不算失焦。焦点离开它们时收起浮窗，主窗口按固定模式决定是否隐藏。
pub fn handle_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    let label = window.label();
    if label != MAIN && label != crate::details::LABEL && label != crate::settings_window::LABEL {
        return;
    }
    match event {
        WindowEvent::Focused(false) if !foreground_is_ours(window) => {
            crate::details::hide(window);
            hide_on_blur(window.app_handle());
        }
        // 缩放变了（改了显示设置，或窗口到了缩放不同的显示器上）：按新的缩放重算窗口高度和可见区域。
        WindowEvent::ScaleFactorChanged { .. } if label == MAIN => {
            if let Some(main) = main_window(window.app_handle()) {
                refit(&main, None);
            }
        }
        WindowEvent::Destroyed if label == MAIN => destroyed(window.app_handle()),
        // 设置窗口被用户拖动后，不再跟着主窗口自动移动。
        WindowEvent::Moved(position) if label == crate::settings_window::LABEL => {
            crate::settings_window::moved(*position);
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if label == MAIN {
                hide(window);
            } else if label == crate::settings_window::LABEL {
                crate::settings_window::close(window);
            } else {
                // 浮窗有焦点时按 Alt+F4：只隐藏，保留窗口并清除显示状态。
                crate::details::hide(window);
            }
        }
        _ => {}
    }
}

/// 前台窗口是主窗口、详情浮窗或设置窗口。失焦事件到达时前台窗口已经切换。
fn foreground_is_ours<R: Runtime, M: Manager<R>>(manager: &M) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    // SAFETY: 只读取前台窗口句柄。
    let foreground = unsafe { GetForegroundWindow() };
    [MAIN, crate::details::LABEL, crate::settings_window::LABEL]
        .iter()
        .any(|label| {
            manager
                .get_webview_window(label)
                .and_then(|w| w.hwnd().ok())
                .is_some_and(|hwnd| hwnd.0 == foreground.0)
        })
}

/// 焦点离开主窗口、详情浮窗和设置窗口：按固定模式隐藏主窗口。
fn hide_on_blur<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = main_window(app) else {
        return;
    };
    let state = app.state::<WindowState>();
    // 新建窗口在渲染完成前不可见，此时的失焦事件忽略。
    if !window.is_visible().unwrap_or(false)
        || !pin_mode(app).hides_on_blur()
        || state.hold_open.load(Ordering::SeqCst)
        // 打开设置窗口期间不因失焦隐藏，两个窗口一直置顶，调设置时能同时看到主窗口。
        || crate::settings_window::is_open(app)
    {
        return;
    }
    // 记下隐藏时间：点击托盘图标导致的失焦隐藏后，同一次点击不再重新打开窗口。
    if let Ok(mut t) = state.hidden_at.lock() {
        *t = Some(Instant::now());
    }
    hide(&window.as_ref().window());
}

/// 可以打开调试面板的窗口。
#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DevtoolsTarget {
    Main,
    Settings,
}

/// 打开窗口网页的调试面板（WebView2 开发者工具，单独的普通窗口，可最小化、最大化、关闭）。
/// 正式版创建窗口时关闭了开发者工具，这里先临时开启；窗口重新创建后恢复关闭。
pub fn open_devtools<R: Runtime>(
    app: &AppHandle<R>,
    target: DevtoolsTarget,
) -> crate::error::AppResult<()> {
    let label = match target {
        DevtoolsTarget::Main => MAIN,
        DevtoolsTarget::Settings => crate::settings_window::LABEL,
    };
    let failed = || {
        crate::error::AppError::new(
            crate::error::ErrorCode::ShellFailure,
            &crate::strings::t().errors.cannot_open,
        )
    };
    let window = app.get_webview_window(label).ok_or_else(failed)?;
    window
        .with_webview(|webview| {
            // SAFETY: 在主线程上使用该窗口自己的 WebView2 对象。
            let result = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.Settings()?.SetAreDevToolsEnabled(true)?;
                    core.OpenDevToolsWindow()
                })
            };
            if let Err(e) = result {
                eprintln!("[window] 打开调试面板失败：{e}");
            }
        })
        .map_err(|e| {
            eprintln!("[window] 打开调试面板失败：{e}");
            failed()
        })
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

    #[test]
    fn 固定方式决定失焦隐藏和置顶() {
        assert!(PinMode::Normal.hides_on_blur() && PinMode::Normal.always_on_top());
        assert!(!PinMode::Pinned.hides_on_blur() && !PinMode::Pinned.always_on_top());
        assert!(!PinMode::PinnedOnTop.hides_on_blur() && PinMode::PinnedOnTop.always_on_top());
    }

    #[test]
    fn 关闭硬件加速时追加禁用_gpu_参数且保留默认参数() {
        let default = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
        assert_eq!(browser_args(true), default);
        assert_eq!(browser_args(false), format!("{default} --disable-gpu"));
    }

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
