//! 音频线程：独占 COM 对象，串行处理请求和回调事件，并把变化合并后推送出去。

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;
use windows::Win32::Media::Audio::{
    IAudioSessionControl2, IAudioSessionEnumerator, IMMDeviceEnumerator, IMMNotificationClient,
    MMDeviceEnumerator,
};
use windows::Win32::System::Com::{
    CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows_core::Interface;

use super::aggregate::{self, SessionData};
use super::amp::Engine;
use super::app_info;
use super::background::{self, Factor};
use super::boost::{self, AmpConfig, Ducked, Effect};
use super::device::{self as device, Device, DeviceNotifier, SessionSource};
use super::fade::{self, Fade};
use super::mic::Mics;
use super::outputs;
use super::session::{self, TrackedSession};
use super::types::{AudioSnapshot, DeviceInfo, OutputDevice, OutputRole, SessionInfo, VolumeState};
use super::{Command, FadeTime, MasterStatus, Msg, Reply, Update};
use crate::error::{AppError, AppResult, ErrorCode};

/// 变化合并窗口：同一窗口内的多次变化只推送一次。
const COALESCE_WINDOW: Duration = Duration::from_millis(16);

/// 两次切换默认输出设备的最小间隔，期间的切换请求等到间隔结束再执行。连续快速切换时会出现一台设备的音量
/// 被带到另一台设备上（本程序在切换时不写音量，推测是系统还在把音频流迁到上一个设备）。
const SWITCH_COOLDOWN: Duration = Duration::from_millis(500);

/// 切换默认设备后，再次枚举会话的时间点（相对上一次）。
const DEVICE_SETTLE_DELAYS: [Duration; 2] =
    [Duration::from_millis(300), Duration::from_millis(1200)];

/// 只改了压低应用的音量（拖动音量条）时，恢复文件最多这么久写一次。增减压低的应用时立即写。
const RECOVERY_SAVE_DELAY: Duration = Duration::from_millis(500);

/// 音频服务句柄，由 Tauri 作为全局状态管理。
pub struct AudioService {
    tx: Sender<Msg>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl AudioService {
    /// 启动音频线程。`emit` 在音频线程上调用，用于把变化推送给前端。
    pub fn start(amp: AmpConfig, emit: impl Fn(Update) + Send + 'static) -> Self {
        let (tx, rx) = mpsc::channel();
        let thread_tx = tx.clone();
        let thread = thread::Builder::new()
            .name("audio".into())
            .spawn(move || run(thread_tx, rx, amp, Box::new(emit)))
            .expect("无法创建音频线程");
        Self {
            tx,
            thread: Mutex::new(Some(thread)),
        }
    }

    /// 向音频线程发送请求并等待结果。
    pub async fn request<T>(&self, make: impl FnOnce(Reply<T>) -> Command) -> AppResult<T> {
        let (reply, result) = oneshot::channel();
        self.tx
            .send(Msg::Command(make(reply)))
            .map_err(|_| thread_down())?;
        result.await.map_err(|_| thread_down())?
    }

    /// 发送请求但不等待结果，供不能等待的调用方（如鼠标钩子）使用。
    pub fn post(&self, make: impl FnOnce(Reply<()>) -> Command) {
        let (reply, _) = oneshot::channel();
        let _ = self.tx.send(Msg::Command(make(reply)));
    }

    /// 通知音频线程退出并等待其释放 COM 资源。可重复调用。
    pub fn shutdown(&self) {
        let _ = self.tx.send(Msg::Command(Command::Shutdown));
        let handle = self.thread.lock().ok().and_then(|mut t| t.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

fn thread_down() -> AppError {
    AppError::new(
        ErrorCode::AudioThreadDown,
        &crate::strings::t().errors.audio_thread_down,
    )
}

fn run(tx: Sender<Msg>, rx: Receiver<Msg>, amp: AmpConfig, emit: Box<dyn Fn(Update) + Send>) {
    if let Err(e) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
        eprintln!("[audio] COM 初始化失败：{e}");
        return;
    }
    // State 必须在 CoUninitialize 之前析构，以便注销所有回调。
    match State::new(tx, amp, emit) {
        Ok(mut state) => state.event_loop(&rx),
        Err(e) => eprintln!("[audio] 音频模块初始化失败：{e}"),
    }
    unsafe { CoUninitialize() };
}

/// 待推送的变化。
#[derive(Default)]
struct Pending {
    deadline: Option<Instant>,
    /// 设备切换等情况，需要推送完整快照。
    full: bool,
}

struct State {
    tx: Sender<Msg>,
    emit: Box<dyn Fn(Update) + Send>,
    enumerator: IMMDeviceEnumerator,
    device_notifier: IMMNotificationClient,
    device: Option<Device>,
    /// 输出设备列表，设备变化时重新读取。
    outputs: Vec<OutputDevice>,
    /// 所有可用输出设备上的会话来源。没有默认设备时为空。
    sources: Vec<SessionSource>,
    /// 以会话实例标识为键，包括默认设备以外的设备上的会话。
    sessions: HashMap<String, TrackedSession>,
    /// 最近一次推送或返回给前端的状态，用于计算差异。
    last: AudioSnapshot,
    pending: Pending,
    /// 最近一次推送给托盘的系统音量状态；外层 `None` 表示尚未推送过。
    reported_master: Option<Option<MasterStatus>>,
    /// 最近一次成功切换默认输出设备的时间，见 `SWITCH_COOLDOWN`。
    last_switch: Option<Instant>,
    /// 冷却期内收到的最后一次切换请求，冷却结束后执行（`Msg::SwitchDue`）。
    deferred_switch: Option<(String, OutputRole, Reply<()>)>,
    /// 最近一次推送给托盘的输出设备列表。
    reported_outputs: Option<Vec<OutputDevice>>,
    amp: AmpConfig,
    /// 被压低的应用（含已退出、等下次出现再还原的），同时写进恢复文件。
    ducked: HashMap<String, Ducked>,
    /// 已还原、但断开的设备上可能还留着压低值的应用，同时写进恢复文件（见 `boost::Recovery`）。
    restored: HashMap<String, Ducked>,
    /// 已压低的会话，用来区分新出现的会话和被外部改了音量的会话。
    ducked_sessions: HashSet<String>,
    /// 放大中的进程（录音的进程树的根）。
    engines: HashMap<u32, Engine>,
    /// 放大线程出错退出的进程和设备。进程还在这个设备上时不再重试，这个应用也不压低，保持原声。
    failed_engines: HashSet<(u32, String)>,
    /// 要放大但放大失败、或进程树不能录（`blocked_pids`）的应用，主窗口标出。
    boost_failed: HashSet<String>,
    /// 不能放大的会话进程（见 `boost::blocked_pids`）和父进程表，会话增减时重新计算。
    blocked_pids: HashSet<u32>,
    parents: HashMap<u32, u32>,
    /// 恢复文件该写入的时间。
    recovery_due: Option<Instant>,
    /// 进行中的音量渐变，见 `set_volume`、`set_mute`。
    fades: HashMap<FadeTarget, Fade>,
    /// 下一步渐变该写入的时间。
    fade_due: Option<Instant>,
    /// 前台窗口所属的进程，本程序的窗口不算（见 `crate::foreground`）。
    foreground: Option<u32>,
    /// 算作前台的应用，后台静音开着时才算，见 `refresh_foreground`。
    foreground_apps: HashSet<String>,
    /// 后台静音名单里正在运行的应用（和刚移出名单、还在恢复的）的后台系数。
    background: HashMap<String, Factor>,
    mics: Mics,
    /// 最近一次推送给托盘的麦克风状态；外层 `None` 表示尚未推送过。
    reported_mic: Option<Option<bool>>,
}

/// 渐变的对象。组音量按组内应用分别渐变。
#[derive(PartialEq, Eq, Hash, Clone)]
enum FadeTarget {
    Master,
    App(String),
}

impl State {
    fn new(
        tx: Sender<Msg>,
        amp: AmpConfig,
        emit: Box<dyn Fn(Update) + Send>,
    ) -> windows_core::Result<Self> {
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)? };
        let device_notifier: IMMNotificationClient = DeviceNotifier { tx: tx.clone() }.into();
        unsafe { enumerator.RegisterEndpointNotificationCallback(&device_notifier)? };

        // 上次运行被强制结束时留下的压低记录，下面同步时还原（不再放大的）或接着用。
        let recovery = amp
            .recovery
            .as_deref()
            .map(boost::load_recovery)
            .unwrap_or_default();
        let mut state = Self {
            tx,
            emit,
            enumerator,
            device_notifier,
            device: None,
            outputs: Vec::new(),
            sources: Vec::new(),
            sessions: HashMap::new(),
            last: AudioSnapshot {
                device: None,
                outputs: Vec::new(),
                apps: Vec::new(),
            },
            pending: Pending::default(),
            reported_master: None,
            last_switch: None,
            deferred_switch: None,
            reported_outputs: None,
            ducked: recovery.ducked,
            restored: recovery.restored,
            amp,
            ducked_sessions: HashSet::new(),
            engines: HashMap::new(),
            failed_engines: HashSet::new(),
            boost_failed: HashSet::new(),
            blocked_pids: HashSet::new(),
            parents: HashMap::new(),
            recovery_due: None,
            fades: HashMap::new(),
            fade_due: None,
            foreground: crate::foreground::foreground_pid().filter(|&p| p != std::process::id()),
            foreground_apps: HashSet::new(),
            background: HashMap::new(),
            mics: Mics::default(),
            reported_mic: None,
        };
        // 打开设备失败时按“没有设备”继续运行，之后设备变化时会重试；
        // 若直接返回错误，音频线程会退出，程序只能重启才能恢复。
        let result = state.open_device();
        state.log_err(result);
        state.sync_amp(true);
        state.refresh_outputs();
        state.last = state.snapshot();
        // 启动时推送一次完整状态：应用和设备记录（`app_history`）据此知道已在运行的应用和
        // 已连接的设备，否则它们要等到下一次变化才会被记下。此时还没有窗口，前端收不到也不需要。
        (state.emit)(Update::Snapshot(state.last.clone()));
        state.report_master();
        state.reopen_mics();
        Ok(state)
    }

    fn event_loop(&mut self, rx: &Receiver<Msg>) {
        loop {
            let deadline = [self.pending.deadline, self.recovery_due, self.fade_due]
                .into_iter()
                .flatten()
                .min();
            let first = match deadline {
                Some(deadline) => {
                    match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                        Ok(msg) => msg,
                        Err(RecvTimeoutError::Timeout) => {
                            self.flush_due();
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                None => match rx.recv() {
                    Ok(msg) => msg,
                    Err(_) => return,
                },
            };

            // 一次取出所有积压的消息，合并同一目标的音量请求。
            let batch = coalesce_requests(std::iter::once(first).chain(rx.try_iter()).collect());
            for msg in batch {
                if !self.handle(msg) {
                    return;
                }
            }
            self.flush_due();
        }
    }

    /// 推送到期的变化、写入到期的恢复文件、走一步渐变。
    fn flush_due(&mut self) {
        let now = Instant::now();
        if self.fade_due.is_some_and(|d| now >= d) {
            self.step_fades();
        }
        if self.pending.deadline.is_some_and(|d| now >= d) {
            self.flush();
        }
        if self.recovery_due.is_some_and(|d| now >= d) {
            self.save_recovery();
        }
    }

    /// 返回 `false` 表示应退出事件循环。
    fn handle(&mut self, msg: Msg) -> bool {
        match msg {
            // 渐变到一半就退出的话，音量会停在半路。
            Msg::Command(Command::Shutdown) => {
                self.finish_fades();
                return false;
            }
            Msg::Command(command) => self.handle_command(command),
            // 自身修改：前端已持有最新值，不再推送回去，避免滑块回跳。托盘图标仍需更新。
            // 外部修改（音量键、音量合成器）不渐变，进行中的渐变停下，以外部的值为准。
            Msg::MasterChanged { is_self } => {
                self.report_master();
                if !is_self {
                    self.fades.remove(&FadeTarget::Master);
                    self.mark_dirty(false);
                }
            }
            Msg::SessionVolumeChanged { is_self: true, .. } => {}
            // 被压低的应用在音量合成器里被改了音量时，当作用户设的新音量，再压回去。
            Msg::SessionVolumeChanged {
                is_self: false,
                session_id,
            } => {
                if let Some(session) = self.sessions.get(&session_id) {
                    let target = FadeTarget::App(session.app.app_id.clone());
                    self.fades.remove(&target);
                }
                self.sync_amp(false);
                self.mark_dirty(false);
            }
            Msg::SessionCreated => {
                let result = self.refresh_sessions();
                self.log_err(result);
                self.sync_amp(true);
                self.mark_dirty(false);
            }
            // 过期的会话不移除，只是不显示：应用之后在同一会话上重新打开音频流（如切换输出设备后
            // 再切回来，流迁回原设备）时，会话直接回到非过期状态，系统不会再发出“新会话”通知，
            // 不继续跟踪就再也看不到这个应用。
            Msg::SessionStateChanged { session_id, state } => {
                if let Some(session) = self.sessions.get_mut(&session_id) {
                    session.state = state;
                }
                // 开始、停止出声时开、关放大线程。
                self.sync_amp(false);
                self.mark_dirty(false);
            }
            Msg::SessionDisconnected { session_id } => {
                self.sessions.remove(&session_id);
                self.sync_amp(true);
                self.mark_dirty(false);
            }
            // 当前设备改名时需要重建（列表和托盘显示设备名），其他设备改名只更新输出设备列表。
            Msg::DeviceRenamed { device_id }
                if self.device.as_ref().is_some_and(|d| d.id == device_id) =>
            {
                self.rebuild_device();
            }
            Msg::DefaultDeviceChanged => self.rebuild_device(),
            Msg::SwitchDue => {
                if let Some((device_id, role, reply)) = self.deferred_switch.take() {
                    self.switch_output(&device_id, role, reply);
                }
            }
            // 之前打开设备失败（如开机时音频服务还没就绪），设备变化时重试。
            Msg::OutputsChanged if self.device.is_none() => self.rebuild_device(),
            // 设备增减时，会话来源也要跟着增减。
            Msg::OutputsChanged => {
                self.refresh_outputs();
                let result = self.sync_sources().and_then(|()| self.refresh_sessions());
                self.log_err(result);
                self.sync_amp(true);
                self.mark_dirty(false);
            }
            Msg::DeviceRenamed { .. } => {
                self.refresh_outputs();
                self.mark_dirty(false);
            }
            // 还原放大失败的应用，主窗口标出。
            Msg::EngineStopped => {
                self.sync_amp(false);
                self.mark_dirty(false);
            }
            Msg::MicChanged => self.report_mic(),
            Msg::MicsChanged => self.reopen_mics(),
        }
        true
    }

    fn handle_command(&mut self, command: Command) {
        match command {
            // 不改基准、不清待推送的变化：其他窗口和应用记录（`app_history`）还要靠下一次推送得知。
            Command::Snapshot(reply) => {
                let _ = reply.send(Ok(self.snapshot()));
            }
            Command::SetMasterVolume(volume, fade, reply) => {
                let result = self.set_volume(FadeTarget::Master, volume, fade);
                self.reply_after_set(reply, result, |last| {
                    if let Some(device) = &mut last.device {
                        device.master.volume = volume;
                    }
                });
            }
            Command::SetMasterMute(muted, fade, reply) => {
                let result = self.set_mute(FadeTarget::Master, muted, fade);
                self.reply_after_set(reply, result, |last| {
                    if let Some(device) = &mut last.device {
                        device.master.muted = muted;
                    }
                });
            }
            // 这两个请求不是由前端发起的，前端不知道新值，因此按外部变化推送。
            // 渐变途中按渐变结束后的值增减、切换。
            Command::AdjustMasterVolume(delta, fade, reply) => {
                let result = self.volume_of(&FadeTarget::Master).and_then(|v| {
                    let volume = (v.volume + delta).clamp(0.0, 1.0);
                    self.set_volume(FadeTarget::Master, volume, fade)
                });
                self.mark_dirty(false);
                let _ = reply.send(result);
            }
            Command::ToggleMasterMute(fade, reply) => {
                let result = self
                    .volume_of(&FadeTarget::Master)
                    .and_then(|v| self.set_mute(FadeTarget::Master, !v.muted, fade));
                self.mark_dirty(false);
                let _ = reply.send(result);
            }
            Command::SetAppVolume(app_id, volume, fade, reply) => {
                let result = self.set_volume(FadeTarget::App(app_id.clone()), volume, fade);
                self.reply_after_set(reply, result, |last| {
                    patch_app(last, &app_id, |v| v.volume = volume);
                });
            }
            Command::AdjustProcessVolume(pid, delta, reply) => {
                // 发声的常常是另一个进程（如浏览器的子进程），按应用标识找，不按进程找。
                let app_id = app_info::app_id_of(pid);
                let target = FadeTarget::App(app_id.clone());
                // 被压低的应用按用户设的音量增减，渐变中的按渐变结束后的值。
                let result =
                    if self.ducked.contains_key(&app_id) || self.fades.contains_key(&target) {
                        self.volume_of(&target).and_then(|v| {
                            let volume = (v.volume + delta).clamp(0.0, 1.0);
                            self.set_volume(target, volume, None)
                        })
                    } else {
                        self.for_app_sessions(&app_id, |s| {
                            let volume = (s.volume()?.volume + delta).clamp(0.0, 1.0);
                            s.set_volume(volume)
                        })
                    };
                // 不同步基准状态：变化由下一次差异推送给前端。
                self.mark_dirty(false);
                let _ = reply.send(result);
            }
            Command::SetGroupVolume(apps, volume, fade, reply) => {
                // 组内应用可能刚好退出，只要有一个成功就算成功。
                let scaled = aggregate::scaled_volumes(&apps, volume);
                let mut results = Vec::new();
                for &(app_id, v) in &scaled {
                    results.push(self.set_volume(FadeTarget::App(app_id.to_owned()), v, fade));
                }
                self.reply_after_set(reply, any_ok(results), |last| {
                    for &(app_id, volume) in &scaled {
                        patch_app(last, app_id, |v| v.volume = volume);
                    }
                });
            }
            Command::SetGroupMute(app_ids, muted, fade, reply) => {
                let results: Vec<_> = app_ids
                    .iter()
                    .map(|app_id| self.set_mute(FadeTarget::App(app_id.clone()), muted, fade))
                    .collect();
                self.reply_after_set(reply, any_ok(results), |last| {
                    for app_id in &app_ids {
                        patch_app(last, app_id, |v| v.muted = muted);
                    }
                });
            }
            Command::SetAppMute(app_id, muted, fade, reply) => {
                let result = self.set_mute(FadeTarget::App(app_id.clone()), muted, fade);
                self.reply_after_set(reply, result, |last| {
                    patch_app(last, &app_id, |v| v.muted = muted);
                });
            }
            // 切换成功后系统发出 `OnDefaultDeviceChanged`，由它重建并推送完整快照。
            // 距上次切换不到 `SWITCH_COOLDOWN` 时记下请求，冷却结束后执行最后一次
            // （快捷键、按钮、托盘菜单都经过这里）。被后来的请求替换掉的直接回复成功。
            Command::SetDefaultOutput(device_id, role, reply) => {
                let remaining = self
                    .last_switch
                    .and_then(|last| SWITCH_COOLDOWN.checked_sub(last.elapsed()))
                    .filter(|d| !d.is_zero());
                // 已有等待中的请求时一律排在它后面，由同一次 `SwitchDue` 执行，保证按顺序。
                if remaining.is_none() && self.deferred_switch.is_none() {
                    self.switch_output(&device_id, role, reply);
                    return;
                }
                match self.deferred_switch.replace((device_id, role, reply)) {
                    Some((_, _, old)) => {
                        let _ = old.send(Ok(()));
                    }
                    None => {
                        let remaining = remaining.unwrap_or_default();
                        let tx = self.tx.clone();
                        thread::spawn(move || {
                            thread::sleep(remaining);
                            let _ = tx.send(Msg::SwitchDue);
                        });
                    }
                }
            }
            // 系统声音不算：上一次的提示音本身会让它短暂处于活跃状态。
            Command::AnyAppPlaying(reply) => {
                let playing = self.sessions.values().any(|s| {
                    s.is_active()
                        && s.app.app_id != app_info::SYSTEM_APP_ID
                        && s.volume().is_ok_and(|v| !v.muted && v.volume > 0.0)
                });
                let _ = reply.send(Ok(playing));
            }
            Command::SetAmp(config) => {
                // 重新打开增幅器时，放大失败过的进程再试一次。
                if config.enabled && !self.amp.enabled {
                    self.failed_engines.clear();
                }
                let recovery = self.amp.recovery.take();
                self.amp = *config;
                // 设置里只有设置文件的位置，恢复文件的位置在启动时就定了。
                self.amp.recovery = self.amp.recovery.take().or(recovery);
                self.sync_amp(true);
                // 还原、压低后主窗口显示的音量会变。
                self.mark_dirty(false);
            }
            Command::SetAmpBoost(app_id, boost, reply) => {
                match app_id {
                    Some(app_id) => {
                        if let Some(b) = self.amp.apps.get_mut(&app_id) {
                            *b = boost;
                        }
                    }
                    None => {
                        if let Some(b) = &mut self.amp.overall {
                            *b = boost;
                        }
                    }
                }
                self.sync_amp(false);
                let _ = reply.send(Ok(()));
            }
            Command::SetReducePercent(app_id, ratio, reply) => {
                match app_id {
                    Some(app_id) => {
                        if let Some(r) = self.amp.reduce_apps.get_mut(&app_id) {
                            *r = ratio;
                        }
                    }
                    None => {
                        if let Some(r) = &mut self.amp.reduce_overall {
                            *r = ratio;
                        }
                    }
                }
                self.sync_amp(false);
                let _ = reply.send(Ok(()));
            }
            Command::SetForeground(pid) => {
                self.foreground = pid;
                if !self.amp.background.is_empty() {
                    self.refresh_foreground();
                    self.sync_amp(false);
                    // 主窗口应用行上的后台静音图标。
                    self.mark_dirty(false);
                }
            }
            Command::ToggleMicMute(reply) => {
                let result = self.mics.toggle().map_err(AppError::from);
                self.report_mic();
                let _ = reply.send(result);
            }
            Command::Shutdown => unreachable!("在 handle 中处理"),
        }
    }

    fn switch_output(&mut self, device_id: &str, role: OutputRole, reply: Reply<()>) {
        let result = outputs::set_default(device_id, role).map_err(|e| {
            eprintln!("[audio] 切换输出设备失败：{e}");
            AppError::new(
                ErrorCode::ComFailure,
                &crate::strings::t().errors.switch_output,
            )
        });
        if result.is_ok() {
            self.last_switch = Some(Instant::now());
        }
        let _ = reply.send(result);
    }

    /// 自身修改成功后，把写入的值同步到基准状态（`patch`），这样它不会出现在下一次差异中。
    /// 只改写入的目标，不重读整份状态：重读会把还没收到通知的外部变化也记为基准，
    /// 通知到达后差异为空，这些变化就再也不会推送给前端。
    fn reply_after_set(
        &mut self,
        reply: Reply<()>,
        result: AppResult<()>,
        patch: impl FnOnce(&mut AudioSnapshot),
    ) {
        if result.is_ok() {
            patch(&mut self.last);
        }
        let _ = reply.send(result);
    }

    fn mark_dirty(&mut self, full: bool) {
        self.pending.full |= full;
        self.pending
            .deadline
            .get_or_insert_with(|| Instant::now() + COALESCE_WINDOW);
    }

    fn flush(&mut self) {
        let full = std::mem::take(&mut self.pending).full;
        let new = self.snapshot();

        if full || aggregate::device_changed(self.last.device.as_ref(), new.device.as_ref()) {
            (self.emit)(Update::Snapshot(new.clone()));
        } else {
            let diff = aggregate::diff(&self.last, &new);
            if let Some(master) = diff.master {
                (self.emit)(Update::Master(master));
            }
            if let Some(outputs) = diff.outputs {
                (self.emit)(Update::Outputs(outputs));
            }
            for app in diff.upserts {
                (self.emit)(Update::AppUpsert(app));
            }
            for app_id in diff.removals {
                (self.emit)(Update::AppRemove(app_id));
            }
        }
        self.last = new;
    }

    /// 系统音量状态有变化时推送给托盘。
    fn report_master(&mut self) {
        let status = self.device.as_ref().map(|d| MasterStatus {
            device_id: d.id.clone(),
            device_name: d.name.clone(),
            volume: d.master().unwrap_or(VolumeState {
                volume: 0.0,
                muted: false,
            }),
        });
        if self.reported_master.as_ref() != Some(&status) {
            self.reported_master = Some(status.clone());
            (self.emit)(Update::MasterStatus(status));
        }
    }

    /// 重新打开默认录音设备并推送状态。
    fn reopen_mics(&mut self) {
        // 先释放旧的，注销回调。
        self.mics = Mics::default();
        self.mics = Mics::open(&self.enumerator, &self.tx);
        self.report_mic();
    }

    /// 麦克风静音状态有变化时推送给托盘。
    fn report_mic(&mut self) {
        let muted = self.mics.muted();
        if self.reported_mic != Some(muted) {
            self.reported_mic = Some(muted);
            (self.emit)(Update::MicStatus(muted));
        }
    }

    fn snapshot(&self) -> AudioSnapshot {
        let Some(device) = &self.device else {
            return AudioSnapshot {
                device: None,
                outputs: self.outputs.clone(),
                apps: Vec::new(),
            };
        };
        let mut master = match device.master() {
            Ok(master) => master,
            Err(e) => {
                eprintln!("[audio] 读取系统音量失败：{e}");
                self.last
                    .device
                    .as_ref()
                    .map(|d| d.master)
                    .unwrap_or(VolumeState {
                        volume: 0.0,
                        muted: false,
                    })
            }
        };
        let own = std::process::id();
        let mut apps = aggregate::aggregate(self.sessions.values().filter_map(|session| {
            // 本程序自己的会话（提示音、增幅器放大后的声音）不显示：它的音量会乘到所有放大的声音上，
            // 调低、静音后被放大的应用看起来正常却没声，所以一直隐藏。
            if session.is_expired() || session.pid == own {
                return None;
            }
            // 读取失败通常是会话刚好退出，跳过即可。
            let volume = session.volume().ok()?;
            Some(SessionData {
                app: &session.app,
                volume,
                other_output: (session.device_id != device.id)
                    .then_some(session.device_id.as_str()),
                info: SessionInfo {
                    pid: session.pid,
                    device_id: session.device_id.clone(),
                    guid: session.guid.clone(),
                    grouping: session.grouping.clone(),
                    active: session.is_active(),
                },
            })
        }));
        // 被压低的应用显示用户设的音量，不显示压低后的；渐变中的显示渐变结束后的。
        for app in &mut apps {
            if let Some(entry) = self.ducked.get(&app.app_id) {
                app.volume.volume = entry.volume;
            }
            app.boost_failed = self.boost_failed.contains(&app.app_id);
            app.background = self
                .background
                .get(&app.app_id)
                .is_some_and(|f| f.target() < 1.0);
            if !self.fades.is_empty()
                && let Some(fade) = self.fades.get(&FadeTarget::App(app.app_id.clone()))
            {
                fade.show(&mut app.volume);
            }
        }
        if let Some(fade) = self.fades.get(&FadeTarget::Master) {
            fade.show(&mut master);
        }
        AudioSnapshot {
            device: Some(DeviceInfo {
                id: device.id.clone(),
                name: device.name.clone(),
                master,
            }),
            outputs: self.outputs.clone(),
            apps,
        }
    }

    fn device(&self) -> AppResult<&Device> {
        self.device.as_ref().ok_or_else(|| {
            AppError::new(ErrorCode::NoDevice, &crate::strings::t().errors.no_device)
        })
    }

    fn open_device(&mut self) -> windows_core::Result<()> {
        self.device = Device::open_default(&self.enumerator, &self.tx)?;
        self.sync_sources()?;
        // 注册新会话通知后必须枚举一次，通知才会开始触发。
        self.refresh_sessions()
    }

    /// 让会话来源与当前可用的输出设备一致：为新设备注册新会话通知，去掉已断开的设备。
    /// 之后需要调用 `refresh_sessions`。
    fn sync_sources(&mut self) -> windows_core::Result<()> {
        if self.device.is_none() {
            self.sources.clear();
            return Ok(());
        }
        let outputs = device::active_outputs(&self.enumerator)?;
        self.sources
            .retain(|s| outputs.iter().any(|(id, _)| *id == s.device_id));
        for (id, output) in outputs {
            if self.sources.iter().any(|s| s.device_id == id) {
                continue;
            }
            // 单个设备失败（通常是刚好被拔出）不影响其他设备。
            match SessionSource::open(&output, id, &self.tx) {
                Ok(source) => self.sources.push(source),
                Err(e) => eprintln!("[audio] 无法读取输出设备上的会话：{e}"),
            }
        }
        Ok(())
    }

    fn rebuild_device(&mut self) {
        // 原设备上的渐变一下子做完，不带到新设备上。
        if let Some(fade) = self.fades.remove(&FadeTarget::Master) {
            let result = self.finish_fade(&FadeTarget::Master, &fade);
            self.log_app_err(result);
        }
        self.close_device();
        let result = self.open_device();
        self.log_err(result);
        self.sync_amp(true);
        self.refresh_outputs();
        self.report_master();
        self.mark_dirty(true);
        // 默认设备变化的通知先到，各应用的音频流随后才迁到新设备，迁过来的会话不一定都有
        // “新会话”通知（见 `SessionStateChanged`）。稍后再枚举两次，补上这些会话。
        let tx = self.tx.clone();
        thread::spawn(move || {
            for delay in DEVICE_SETTLE_DELAYS {
                thread::sleep(delay);
                if tx.send(Msg::SessionCreated).is_err() {
                    return;
                }
            }
        });
    }

    /// 读取失败时保留原来的列表。有变化时推送给托盘菜单。
    fn refresh_outputs(&mut self) {
        match outputs::list(&self.enumerator) {
            Ok(outputs) => self.outputs = outputs,
            Err(e) => eprintln!("[audio] 读取输出设备列表失败：{e}"),
        }
        if self.reported_outputs.as_ref() != Some(&self.outputs) {
            self.reported_outputs = Some(self.outputs.clone());
            (self.emit)(Update::TrayOutputs(self.outputs.clone()));
        }
    }

    fn close_device(&mut self) {
        self.sessions.clear();
        self.sources.clear();
        self.device = None;
    }

    /// 重新枚举所有输出设备上的会话：为新会话注册回调，移除已消失的会话。
    /// 单个设备枚举失败时保留它上面已跟踪的会话，只返回第一个错误。
    fn refresh_sessions(&mut self) -> windows_core::Result<()> {
        let Some(default_id) = self.device.as_ref().map(|d| d.id.clone()) else {
            self.sessions.clear();
            return Ok(());
        };
        let mut seen = HashSet::new();
        let mut first_error = None;
        for i in 0..self.sources.len() {
            let device_id = self.sources[i].device_id.clone();
            let result = self.refresh_source(i, device_id != default_id, &mut seen);
            if let Err(e) = result {
                self.sessions
                    .iter()
                    .filter(|(_, s)| s.device_id == device_id)
                    .for_each(|(id, _)| {
                        seen.insert(id.clone());
                    });
                first_error.get_or_insert(e);
            }
        }
        self.sessions.retain(|id, _| seen.contains(id));
        first_error.map_or(Ok(()), Err)
    }

    /// 枚举第 `index` 个会话来源，把看到的会话记入 `seen`。系统声音始终跟随默认设备，其他设备上的
    /// 系统声音会话（`skip_system`）不显示，否则每个设备都会多出一个系统声音。
    fn refresh_source(
        &mut self,
        index: usize,
        skip_system: bool,
        seen: &mut HashSet<String>,
    ) -> windows_core::Result<()> {
        let source = &self.sources[index];
        let list = unsafe { source.sessions.GetSessionEnumerator()? };
        let count = unsafe { list.GetCount()? };
        let device_id = source.device_id.clone();
        for i in 0..count {
            // 单个会话读取失败（通常是刚好退出）只跳过它，不影响其他会话的跟踪和清理。
            let (control, id) = match read_session(&list, i) {
                Ok(Some(session)) => session,
                Ok(None) => continue,
                Err(e) => {
                    eprintln!("[audio] 读取会话失败：{e}");
                    continue;
                }
            };
            if skip_system && app_info::is_system_sounds(&control) {
                continue;
            }
            seen.insert(id.clone());
            if self.sessions.contains_key(&id) {
                continue;
            }
            match TrackedSession::new(control, id.clone(), device_id.clone(), &self.tx) {
                Ok(tracked) => {
                    self.sessions.insert(id, tracked);
                }
                Err(e) => eprintln!("[audio] 无法跟踪会话：{e}"),
            }
        }
        Ok(())
    }

    fn for_app_sessions(
        &self,
        app_id: &str,
        action: impl Fn(&TrackedSession) -> windows_core::Result<()>,
    ) -> AppResult<()> {
        // 某个会话失败（如刚好失效）不影响同一应用的其他会话，有一个成功就算成功。
        let results: Vec<AppResult<()>> = self
            .sessions
            .values()
            .filter(|s| s.app.app_id == app_id)
            .map(|session| Ok(action(session)?))
            .collect();
        if results.is_empty() {
            return Err(app_stopped());
        }
        any_ok(results)
    }

    /// 本程序发起的音量修改，`fade` 见 [`Command`]。
    fn set_volume(&mut self, target: FadeTarget, volume: f32, fade: FadeTime) -> AppResult<()> {
        let now = Instant::now();
        if let Some(f) = self.fades.get_mut(&target) {
            match fade {
                // 从当前位置重新开始；静音途中只改静音后写回的音量。
                Some(duration) if f.mute_restore.is_none() => {
                    *f = Fade::new(f.value(now), volume, duration, now);
                }
                _ => f.retarget(volume),
            }
            return Ok(());
        }
        if let Some(duration) = fade {
            let current = self.volume_of(&target)?.volume;
            if current != volume {
                self.start_fade(target, Fade::new(current, volume, duration, now));
                return Ok(());
            }
        }
        self.write_volume(&target, volume)
    }

    /// 本程序发起的静音、取消静音。渐变时静音先降到 0 再静音，取消静音先把音量设为 0 再升上去，
    /// 音量合成器里的数值跟着变，结束后回到原来的音量。
    fn set_mute(&mut self, target: FadeTarget, muted: bool, fade: FadeTime) -> AppResult<()> {
        let now = Instant::now();
        if let Some(f) = self.fades.remove(&target) {
            // 正在往同一个方向变：不用再做什么。
            if muted == f.mute_restore.is_some() {
                self.fades.insert(target, f);
                return Ok(());
            }
            // 还没真正静音（静音只在降到 0 之后），从当前位置转向。
            let (from, volume) = (f.value(now), f.end_volume());
            return match fade {
                Some(duration) if muted => {
                    self.start_fade(target, Fade::to_mute(from, volume, duration, now));
                    Ok(())
                }
                Some(duration) => {
                    self.start_fade(target, Fade::new(from, volume, duration, now));
                    Ok(())
                }
                None => self
                    .write_volume(&target, volume)
                    .and_then(|()| self.write_mute(&target, muted)),
            };
        }
        let Some(duration) = fade else {
            return self.write_mute(&target, muted);
        };
        let current = self.volume_of(&target)?;
        if current.muted == muted || current.volume == 0.0 {
            return self.write_mute(&target, muted);
        }
        if muted {
            self.start_fade(
                target,
                Fade::to_mute(current.volume, current.volume, duration, now),
            );
        } else {
            self.write_volume(&target, 0.0)?;
            self.write_mute(&target, false)?;
            self.start_fade(target, Fade::new(0.0, current.volume, duration, now));
        }
        Ok(())
    }

    fn start_fade(&mut self, target: FadeTarget, fade: Fade) {
        self.fades.insert(target, fade);
        self.fade_due
            .get_or_insert_with(|| Instant::now() + fade::TICK);
    }

    /// 每个渐变走一步，到终点的结束。应用退出、设备断开等写入失败时停下。
    fn step_fades(&mut self) {
        let now = Instant::now();
        for (target, fade) in std::mem::take(&mut self.fades) {
            if fade.is_done(now) {
                let result = self.finish_fade(&target, &fade);
                self.log_app_err(result);
            } else if self.write_volume(&target, fade.value(now)).is_ok() {
                self.fades.insert(target, fade);
            }
        }
        // 后台系数在 `sync_amp` 里按此刻的值写进会话，到头的这一步写终点值。
        if self.background.values().any(Factor::is_fading) {
            self.sync_amp(false);
            self.background
                .values_mut()
                .for_each(|f| f.finish_if_done(now));
        }
        let fading = !self.fades.is_empty() || self.background.values().any(Factor::is_fading);
        self.fade_due = fading.then(|| now + fade::TICK);
    }

    /// 直接写入渐变结束后的状态。
    fn finish_fade(&mut self, target: &FadeTarget, fade: &Fade) -> AppResult<()> {
        match fade.mute_restore {
            Some(restore) => self
                .write_mute(target, true)
                .and_then(|()| self.write_volume(target, restore)),
            None => self.write_volume(target, fade.end_volume()),
        }
    }

    fn finish_fades(&mut self) {
        for (target, fade) in std::mem::take(&mut self.fades) {
            let result = self.finish_fade(&target, &fade);
            self.log_app_err(result);
        }
        self.fade_due = None;
    }

    /// 音量和静音状态，同主窗口显示的：应用取各会话中最大的音量，全部静音才算静音；被压低的取用户设的音量；
    /// 渐变中的取渐变结束后的。
    fn volume_of(&self, target: &FadeTarget) -> AppResult<VolumeState> {
        let mut state = match target {
            FadeTarget::Master => self.device()?.master()?,
            FadeTarget::App(app_id) => {
                let mut state: Option<VolumeState> = None;
                for session in self.sessions.values().filter(|s| s.app.app_id == *app_id) {
                    let Ok(v) = session.volume() else { continue };
                    state = Some(match state {
                        Some(s) => VolumeState {
                            volume: s.volume.max(v.volume),
                            muted: s.muted && v.muted,
                        },
                        None => v,
                    });
                }
                let mut state = state.ok_or_else(app_stopped)?;
                if let Some(entry) = self.ducked.get(app_id) {
                    state.volume = entry.volume;
                }
                state
            }
        };
        if let Some(fade) = self.fades.get(target) {
            fade.show(&mut state);
        }
        Ok(state)
    }

    fn write_volume(&mut self, target: &FadeTarget, volume: f32) -> AppResult<()> {
        match target {
            FadeTarget::Master => Ok(self.device()?.set_master_volume(volume)?),
            FadeTarget::App(app_id) => self.set_app_volume(app_id, volume),
        }
    }

    fn write_mute(&self, target: &FadeTarget, muted: bool) -> AppResult<()> {
        match target {
            FadeTarget::Master => Ok(self.device()?.set_master_mute(muted)?),
            FadeTarget::App(app_id) => self.for_app_sessions(app_id, |s| s.set_mute(muted)),
        }
    }

    fn log_app_err(&self, result: AppResult<()>) {
        if let Err(e) = result {
            eprintln!("[audio] 音量渐变：{}", e.message);
        }
    }

    /// 设置应用音量。被压低的应用记下用户设的音量，会话音量写压低后的值。
    fn set_app_volume(&mut self, app_id: &str, volume: f32) -> AppResult<()> {
        let Some(entry) = self.ducked.get_mut(app_id) else {
            return self.for_app_sessions(app_id, |s| s.set_volume(volume));
        };
        entry.volume = volume;
        let level = entry.level();
        self.mark_recovery(false);
        self.for_app_sessions(app_id, |s| s.set_volume(level))
    }

    /// 让会话音量和放大线程与增幅器、音量减小的设置一致：要放大的应用压低、开放大线程，要减小的
    /// 只压低，都不用的还原。`tree_changed`：会话有增减，要重新读父进程表。
    fn sync_amp(&mut self, tree_changed: bool) {
        // 都没开、也没有要还原的应用时什么都不用做（平时音量变化都会走到这里）。
        if !self.amp.any_enabled()
            && self.ducked.is_empty()
            && self.engines.is_empty()
            && self.background.is_empty()
            && (self.restored.is_empty() || !tree_changed)
        {
            self.boost_failed.clear();
            return;
        }
        let now = Instant::now();
        if tree_changed && !self.amp.background.is_empty() {
            self.refresh_foreground();
        }
        self.update_background(now);
        let own = std::process::id();
        // 会话进程 → 所属应用（不含本程序和系统声音）。
        let session_pids: HashMap<u32, String> = self
            .sessions
            .values()
            .filter(|s| s.pid != 0 && s.pid != own)
            .map(|s| (s.pid, s.app.app_id.clone()))
            .collect();
        if !self.amp.enabled {
            self.parents.clear();
            self.blocked_pids.clear();
        } else if tree_changed {
            self.parents = app_info::parent_pids();
            let blocked = boost::blocked_pids(&session_pids, &self.parents, own);
            if blocked != self.blocked_pids && !blocked.is_empty() {
                eprintln!("[amp] 这些进程的进程树里有本程序或别的应用，不能放大：{blocked:?}");
            }
            self.blocked_pids = blocked;
        }
        let blocked_apps: HashSet<&str> = session_pids
            .iter()
            .filter(|(pid, _)| self.blocked_pids.contains(pid))
            .map(|(_, app_id)| app_id.as_str())
            .collect();
        // 出错退出的放大线程（激活失败、设备被拔出等）记为失败。进程还在这个设备上出声（会话没过期）时
        // 一直算失败，换了设备或重新启动后再试。
        let failed = &mut self.failed_engines;
        self.engines.retain(|pid, engine| {
            let done = engine.is_done();
            if done {
                failed.insert((*pid, engine.device_id.clone()));
            }
            !done
        });
        let roots: Vec<(u32, &str, &str)> = self
            .sessions
            .values()
            .filter(|s| s.pid != 0 && s.pid != own && !s.is_expired())
            .map(|s| {
                let root = boost::capture_root(s.pid, &session_pids, &self.parents);
                (root, s.device_id.as_str(), s.app.app_id.as_str())
            })
            .collect();
        failed.retain(|(pid, device)| roots.iter().any(|&(r, d, _)| r == *pid && d == device));
        let failed_apps: HashSet<&str> = roots
            .iter()
            .filter(|&&(r, d, _)| failed.contains(&(r, d.to_owned())))
            .map(|&(_, _, app_id)| app_id)
            .collect();
        // 进程树不能录、放大失败的应用不放大，也不压低（减小不录音，不受影响）。
        let target = |app_id: &str| match self.amp.effect_of(app_id) {
            Some(Effect::Boost(_))
                if blocked_apps.contains(app_id) || failed_apps.contains(app_id) =>
            {
                None
            }
            effect => effect,
        };
        self.boost_failed = failed_apps
            .iter()
            .chain(&blocked_apps)
            .filter(|a| matches!(self.amp.effect_of(a), Some(Effect::Boost(_))))
            .map(|a| (*a).to_owned())
            .collect();

        // 按应用分组：会话标识和当前音量。
        let mut apps: HashMap<&str, Vec<(&str, f32)>> = HashMap::new();
        for (id, session) in &self.sessions {
            if session.pid == own {
                continue;
            }
            // 读不到音量通常是会话刚好退出，跳过。
            if let Ok(v) = session.volume() {
                apps.entry(session.app.app_id.as_str())
                    .or_default()
                    .push((id.as_str(), v.volume));
            }
        }

        // 会话音量压到用户音量的多少：放大、减小的比例再乘后台系数，都不用时为 `None`。
        let ratio_of = |app_id: &str| {
            let factor = self.background.get(app_id).map_or(1.0, |f| f.value(now));
            match target(app_id) {
                Some(effect) => Some(effect.ratio(self.amp.duck) * factor),
                None => (factor < 1.0).then_some(factor),
            }
        };
        let mut writes: Vec<(String, f32)> = Vec::new();
        let mut structural = false;
        let mut changed = false;
        for (app_id, sessions) in &apps {
            match (ratio_of(app_id), self.ducked.get(*app_id).copied()) {
                (Some(ratio), entry) => {
                    // 第一次压低：用户设的音量取各会话的最大值（与主窗口显示的一致）。
                    let mut entry = entry.unwrap_or_else(|| {
                        structural = true;
                        self.restored.remove(*app_id);
                        Ducked {
                            volume: sessions.iter().fold(0.0, |m, &(_, v)| m.max(v)),
                            ratio,
                        }
                    });
                    // 已压低的会话音量变了：在音量合成器等处被改了，当作用户设的新音量。
                    if let Some(&(_, v)) = sessions.iter().find(|&&(id, v)| {
                        self.ducked_sessions.contains(id) && !boost::same_volume(v, entry.level())
                    }) {
                        entry.volume = v;
                        changed = true;
                    }
                    if entry.ratio != ratio {
                        entry.ratio = ratio;
                        changed = true;
                    }
                    for &(id, v) in sessions {
                        if !boost::same_volume(v, entry.level()) {
                            writes.push((id.to_owned(), entry.level()));
                        }
                    }
                    self.ducked.insert((*app_id).to_owned(), entry);
                }
                // 不再放大、减小或后台静音：还原压低过的会话。没压低过、音量也不是压低值的（用户在本程序没运行时改过）不动。
                (None, Some(entry)) => {
                    for &(id, v) in sessions {
                        if self.ducked_sessions.contains(id) || boost::same_volume(v, entry.level())
                        {
                            writes.push((id.to_owned(), entry.volume));
                        }
                    }
                    self.ducked.remove(*app_id);
                    self.restored.insert((*app_id).to_owned(), entry);
                    structural = true;
                }
                // 会话增减时（如断开的设备又连上）：音量正好是压低值的会话是压低时断开、没还原到的。
                (None, None) if tree_changed => {
                    if let Some(entry) = self.restored.get(*app_id) {
                        for &(id, v) in sessions {
                            if boost::same_volume(v, entry.level()) {
                                writes.push((id.to_owned(), entry.volume));
                            }
                        }
                    }
                }
                (None, None) => {}
            }
        }
        for (id, volume) in writes {
            if let Some(session) = self.sessions.get(&id)
                && let Err(e) = session.set_volume(volume)
            {
                eprintln!("[amp] 无法设置会话音量：{e}");
            }
        }
        self.ducked_sessions = self
            .sessions
            .iter()
            .filter(|(_, s)| self.ducked.contains_key(&s.app.app_id) && s.pid != own)
            .map(|(id, _)| id.clone())
            .collect();
        // 放大线程：要放大的应用里正在出声的进程，从同一应用最上层的会话进程录。
        let mut wanted: HashMap<u32, (String, f32)> = HashMap::new();
        for session in self.sessions.values() {
            if session.pid == 0 || session.pid == own || !session.is_active() {
                continue;
            }
            let Some(Effect::Boost(boost)) = target(&session.app.app_id) else {
                continue;
            };
            let root = boost::capture_root(session.pid, &session_pids, &self.parents);
            wanted
                .entry(root)
                .or_insert_with(|| (session.device_id.clone(), boost / self.amp.duck));
        }
        self.engines.retain(|pid, engine| {
            wanted
                .get(pid)
                .is_some_and(|(device, _)| *device == engine.device_id)
        });
        // 放大失败的应用不在 `wanted` 里（`target` 为 `None`），不会重试。
        for (pid, (device, gain)) in wanted {
            match self.engines.get(&pid) {
                Some(engine) => engine.set(gain, self.amp.limiter),
                None => {
                    let engine =
                        Engine::start(pid, device, gain, self.amp.limiter, self.tx.clone());
                    self.engines.insert(pid, engine);
                }
            }
        }
        if structural || changed {
            self.mark_recovery(structural);
        }
    }

    /// 重新算哪些应用算前台：前台进程和它没有窗口的子孙进程（`background::foreground_family`）里出声的
    /// 应用，以及和前台进程同一个 exe 的应用（浏览器的音频进程等）。文件资源管理器窗口在前台时只算资源管理器
    /// 自己：从开始菜单、桌面打开的程序都是它的子进程，否则只在托盘运行的应用都会算前台。
    fn refresh_foreground(&mut self) {
        self.foreground_apps.clear();
        let Some(pid) = self.foreground else {
            return;
        };
        let foreground_app = app_info::app_id_of(pid);
        let family = if crate::foreground::shell_pid() == Some(pid) {
            HashSet::from([pid])
        } else {
            background::foreground_family(
                pid,
                &app_info::parent_pids(),
                &crate::foreground::pids_with_windows(),
            )
        };
        self.foreground_apps = self
            .sessions
            .values()
            .filter(|s| family.contains(&s.pid))
            .map(|s| s.app.app_id.clone())
            .collect();
        self.foreground_apps.insert(foreground_app);
    }

    /// 按设置和前台应用更新各应用后台系数的目标值，开着“音量渐变”时开始渐变。
    /// 应用刚出现、刚加入名单时直接用目标值，不渐变。
    fn update_background(&mut self, now: Instant) {
        let running: HashSet<&str> = self
            .sessions
            .values()
            .map(|s| s.app.app_id.as_str())
            .collect();
        let listed = &self.amp.background;
        // 退出的应用不再记；移出名单的恢复到 1 后不再记。
        self.background.retain(|app_id, f| {
            running.contains(app_id.as_str())
                && (listed.contains_key(app_id) || f.target() < 1.0 || f.is_fading())
        });
        for app_id in running {
            let target = match listed.get(app_id) {
                Some(&factor) if !self.foreground_apps.contains(app_id) => factor,
                _ => 1.0,
            };
            match self.background.get_mut(app_id) {
                Some(factor) => factor.set(target, self.amp.fade, now),
                None if listed.contains_key(app_id) => {
                    self.background
                        .insert(app_id.to_owned(), Factor::new(target));
                }
                None => {}
            }
        }
        if self.background.values().any(Factor::is_fading) {
            self.fade_due.get_or_insert(now + fade::TICK);
        }
    }

    /// 恢复文件要更新。`now`：增减了压低的应用，马上写；只改了音量的稍后写，拖动音量条时不频繁写文件。
    fn mark_recovery(&mut self, now: bool) {
        let due = Instant::now()
            + if now {
                Duration::ZERO
            } else {
                RECOVERY_SAVE_DELAY
            };
        self.recovery_due = Some(self.recovery_due.map_or(due, |d| d.min(due)));
    }

    fn save_recovery(&mut self) {
        self.recovery_due = None;
        if let Some(path) = &self.amp.recovery {
            boost::save_recovery(path, &self.ducked, &self.restored);
        }
    }

    fn log_err(&self, result: windows_core::Result<()>) {
        if let Err(e) = result {
            eprintln!("[audio] {e}");
        }
    }
}

impl Drop for State {
    fn drop(&mut self) {
        // 退出时还原所有被压低的应用；已退出的应用留在恢复文件里，下次出现时还原。
        self.amp.enabled = false;
        self.amp.reduce_enabled = false;
        self.amp.background.clear();
        self.background.clear();
        self.sync_amp(false);
        self.save_recovery();
        self.close_device();
        let _ = unsafe {
            self.enumerator
                .UnregisterEndpointNotificationCallback(&self.device_notifier)
        };
    }
}

fn app_stopped() -> AppError {
    AppError::new(
        ErrorCode::AppNotFound,
        &crate::strings::t().errors.app_stopped,
    )
}

/// 一组操作中只要有一个成功就算成功；全部失败时返回第一个错误。
fn any_ok(results: Vec<AppResult<()>>) -> AppResult<()> {
    if results.iter().any(Result::is_ok) {
        return Ok(());
    }
    results.into_iter().next().unwrap_or(Ok(()))
}

/// 修改基准状态中某个应用的音量状态。
fn patch_app(last: &mut AudioSnapshot, app_id: &str, patch: impl FnOnce(&mut VolumeState)) {
    if let Some(app) = last.apps.iter_mut().find(|a| a.app_id == app_id) {
        patch(&mut app.volume);
    }
}

/// 读取第 `i` 个会话及其实例标识。过期的会话也读取并跟踪（不显示），它可能重新开始播放。
fn read_session(
    list: &IAudioSessionEnumerator,
    i: i32,
) -> windows_core::Result<Option<(IAudioSessionControl2, String)>> {
    let control: IAudioSessionControl2 = unsafe { list.GetSession(i)? }.cast()?;
    let id = session::instance_id(&control)?;
    Ok(Some((control, id)))
}

#[derive(PartialEq, Eq, Hash)]
enum VolumeTarget {
    Master,
    App(String),
    /// 以组内应用标识区分不同的组。
    Group(Vec<String>),
    /// 应用或整体（`None`）的增幅。
    Boost(Option<String>),
}

/// 同一批消息中，同一目标的音量请求只执行最后一个，其余直接回复成功。
/// 拖动滑块时前端会连续发送请求，这样音频线程不会积压过期的中间值。
fn coalesce_requests(batch: Vec<Msg>) -> Vec<Msg> {
    let target = |msg: &Msg| match msg {
        Msg::Command(Command::SetMasterVolume(..)) => Some(VolumeTarget::Master),
        Msg::Command(Command::SetAppVolume(app_id, ..)) => Some(VolumeTarget::App(app_id.clone())),
        Msg::Command(Command::SetGroupVolume(apps, ..)) => Some(VolumeTarget::Group(
            apps.iter().map(|(app_id, _)| app_id.clone()).collect(),
        )),
        Msg::Command(Command::SetAmpBoost(app_id, ..)) => Some(VolumeTarget::Boost(app_id.clone())),
        _ => None,
    };

    let mut last_index = HashMap::new();
    let mut last_rebuild = None;
    let mut last_refresh = None;
    let mut last_outputs = None;
    for (i, msg) in batch.iter().enumerate() {
        if let Some(target) = target(msg) {
            last_index.insert(target, i);
        }
        match msg {
            Msg::DefaultDeviceChanged => last_rebuild = Some(i),
            Msg::SessionCreated => last_refresh = Some(i),
            Msg::OutputsChanged => last_outputs = Some(i),
            _ => {}
        }
    }

    batch
        .into_iter()
        .enumerate()
        // 重建设备、重新枚举会话、读取输出设备列表都读取完整状态，同一批中只需执行最后一次。
        // 插拔设备时系统会连续发出多个通知；重建设备时也会读取输出设备列表。
        .filter(|(i, msg)| match msg {
            Msg::DefaultDeviceChanged => last_rebuild == Some(*i),
            Msg::SessionCreated => last_refresh == Some(*i),
            Msg::OutputsChanged => last_rebuild.is_none() && last_outputs == Some(*i),
            _ => true,
        })
        .filter_map(|(i, msg)| match target(&msg) {
            Some(t) if last_index[&t] != i => {
                if let Msg::Command(
                    Command::SetMasterVolume(_, _, reply)
                    | Command::SetAppVolume(_, _, _, reply)
                    | Command::SetGroupVolume(_, _, _, reply)
                    | Command::SetAmpBoost(_, _, reply),
                ) = msg
                {
                    let _ = reply.send(Ok(()));
                }
                None
            }
            _ => Some(msg),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_master(volume: f32) -> (Msg, oneshot::Receiver<AppResult<()>>) {
        let (tx, rx) = oneshot::channel();
        (Msg::Command(Command::SetMasterVolume(volume, None, tx)), rx)
    }

    fn set_app(app_id: &str, volume: f32) -> (Msg, oneshot::Receiver<AppResult<()>>) {
        let (tx, rx) = oneshot::channel();
        (
            Msg::Command(Command::SetAppVolume(app_id.into(), volume, None, tx)),
            rx,
        )
    }

    fn volume_of(msg: &Msg) -> f32 {
        match msg {
            Msg::Command(Command::SetMasterVolume(v, ..) | Command::SetAppVolume(_, v, ..)) => *v,
            _ => panic!("不是音量请求"),
        }
    }

    #[test]
    fn 同一目标只保留最后一个音量请求() {
        let (m1, mut r1) = set_master(0.1);
        let (a1, mut r2) = set_app("edge", 0.2);
        let (m2, _r3) = set_master(0.3);
        let (b1, _r4) = set_app("music", 0.4);
        let (a2, _r5) = set_app("edge", 0.5);

        let kept = coalesce_requests(vec![m1, a1, m2, b1, a2, Msg::SessionCreated]);
        let volumes: Vec<_> = kept.iter().take(3).map(volume_of).collect();
        assert_eq!(volumes, [0.3, 0.4, 0.5]);
        assert!(matches!(kept[3], Msg::SessionCreated));

        // 被丢弃的请求也要收到回复，否则前端的 Promise 永远不会结束。
        assert!(matches!(r1.try_recv(), Ok(Ok(()))));
        assert!(matches!(r2.try_recv(), Ok(Ok(()))));
    }

    #[test]
    fn 同一批中设备重建和会话枚举只执行最后一次() {
        let batch = vec![
            Msg::DefaultDeviceChanged,
            Msg::SessionCreated,
            Msg::MasterChanged { is_self: false },
            Msg::DefaultDeviceChanged,
            Msg::SessionCreated,
        ];
        let kept = coalesce_requests(batch);
        assert_eq!(kept.len(), 3);
        assert!(matches!(kept[0], Msg::MasterChanged { is_self: false }));
        assert!(matches!(kept[1], Msg::DefaultDeviceChanged));
        assert!(matches!(kept[2], Msg::SessionCreated));
    }

    #[test]
    fn 同一批中输出设备列表只读取一次() {
        let kept = coalesce_requests(vec![
            Msg::OutputsChanged,
            Msg::SessionCreated,
            Msg::OutputsChanged,
        ]);
        assert_eq!(kept.len(), 2);
        assert!(matches!(kept[1], Msg::OutputsChanged));

        // 重建设备时会一并读取，不再单独读取。
        let kept = coalesce_requests(vec![Msg::OutputsChanged, Msg::DefaultDeviceChanged]);
        assert_eq!(kept.len(), 1);
        assert!(matches!(kept[0], Msg::DefaultDeviceChanged));
    }
}
