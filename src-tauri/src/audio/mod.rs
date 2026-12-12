//! 音频模块。所有 COM 对象只在音频线程上创建和调用，
//! COM 回调只把事件转成 [`Msg`] 发回音频线程，回调里不调用 Core Audio 接口、不注册或注销通知。

mod aggregate;
mod amp;
mod app_info;
mod background;
mod boost;
mod device;
mod fade;
mod limiter;
mod mic;
mod outputs;
mod session;
mod thread;
mod types;

pub use app_info::SYSTEM_APP_ID;
pub use boost::AmpConfig;
pub use limiter::LimiterMode;
pub use thread::AudioService;
use tokio::sync::oneshot;
#[cfg(test)]
pub use types::DeviceInfo;
pub use types::{AppAudio, AudioSnapshot, OutputDevice, OutputKind, OutputRole, VolumeState};
use windows::Win32::Media::Audio::AudioSessionState;
use windows::Win32::System::Com::CoTaskMemFree;
use windows_core::{GUID, PWSTR};

use crate::error::AppResult;

/// 本程序发起的音量修改都带上这个标识，回调据此区分自身修改和外部修改。
pub const EVENT_CONTEXT: GUID = GUID::from_u128(0x6f1c2b9e_4a53_4d8e_9c1a_7e3b5d20a41f);

type Reply<T> = oneshot::Sender<AppResult<T>>;

/// 渐变时长，见 [`Command`]。
pub type FadeTime = Option<std::time::Duration>;

/// 音频线程推送出去的变化。
#[derive(Debug)]
pub enum Update {
    Snapshot(AudioSnapshot),
    Master(VolumeState),
    /// 输出设备列表变化（插拔、改名、默认通信设备变化）。默认设备变化时推送完整快照。
    Outputs(Vec<OutputDevice>),
    AppUpsert(AppAudio),
    AppRemove(String),
    /// 系统音量的当前状态，供托盘图标使用。与 `Master` 不同，本程序自身的修改也会推送。
    /// 没有输出设备时为 `None`。
    MasterStatus(Option<MasterStatus>),
    /// 输出设备列表，供托盘菜单使用。有变化时推送，包括启动后的第一次读取。
    TrayOutputs(Vec<OutputDevice>),
    /// 麦克风是否全部静音，供托盘菜单使用；没有麦克风时为 `None`。有变化时推送。
    MicStatus(Option<bool>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct MasterStatus {
    /// 托盘提示按它查找设备的重命名。
    pub device_id: String,
    pub device_name: String,
    pub volume: VolumeState,
}

/// Tauri 命令发给音频线程的请求。
///
/// 带 `FadeTime` 的请求：可以渐变的操作（点击音量条、输入数字、静音、快捷键）且开着“音量渐变”时为渐变时长，
/// 否则为 `None`（拖动、滚轮），遇到进行中的渐变只改终点，见 `fade::Fade::retarget`。
pub enum Command {
    Snapshot(Reply<AudioSnapshot>),
    SetMasterVolume(f32, FadeTime, Reply<()>),
    SetMasterMute(bool, FadeTime, Reply<()>),
    /// 在当前系统音量上增减，用于托盘滚轮、音量快捷键。结果会推送给前端。
    AdjustMasterVolume(f32, FadeTime, Reply<()>),
    /// 切换系统静音，用于托盘中键、静音快捷键。结果会推送给前端。
    ToggleMasterMute(FadeTime, Reply<()>),
    SetAppVolume(String, f32, FadeTime, Reply<()>),
    /// 在进程所属应用的当前音量上增减，用于按住键滚轮调前台应用。结果会推送给前端。
    /// 该应用没有在发声时返回错误。
    AdjustProcessVolume(u32, f32, Reply<()>),
    SetAppMute(String, bool, FadeTime, Reply<()>),
    /// 组音量：按比例缩放组内应用。参数为组内应用、各应用在组音量 100% 时的音量、新的组音量。
    SetGroupVolume(Vec<(String, f32)>, f32, FadeTime, Reply<()>),
    /// 组静音：组内所有应用一起静音或取消静音。
    SetGroupMute(Vec<String>, bool, FadeTime, Reply<()>),
    /// 切换默认输出设备。
    SetDefaultOutput(String, OutputRole, Reply<()>),
    /// 是否有应用正在发声（不含系统声音、已静音或音量为 0 的），用于决定是否播放滚轮提示音。
    AnyAppPlaying(Reply<bool>),
    /// 增幅器、音量减小或后台静音的设置变化（保存设置后）。
    SetAmp(Box<AmpConfig>),
    /// 拖动增幅条时只改增益，不写设置文件，松手后由保存设置（`SetAmp`）记下。
    /// 应用为 `None` 时是整体增幅。增幅为倍数。
    SetAmpBoost(Option<String>, f32, Reply<()>),
    /// 拖动音量减小条时只改比例（0–1），同 `SetAmpBoost`。
    SetReducePercent(Option<String>, f32, Reply<()>),
    /// 前台窗口换了，参数为它所属的进程（见 `crate::foreground`），后台静音据此判断哪些应用在后台。
    /// 本程序自己的窗口、桌面和任务栏等系统界面不发。前台应用的窗口最小化时为 `None`。
    SetForeground(Option<u32>),
    /// 切换麦克风静音（见 `mic::Mics::toggle`），返回切换后的状态，没有麦克风时为 `None`。
    ToggleMicMute(Reply<Option<bool>>),
    Shutdown,
}

/// 音频线程的消息队列：请求和 COM 回调事件共用一个通道。
pub enum Msg {
    Command(Command),
    MasterChanged {
        is_self: bool,
    },
    SessionCreated,
    SessionVolumeChanged {
        is_self: bool,
        session_id: String,
    },
    SessionStateChanged {
        session_id: String,
        state: AudioSessionState,
    },
    SessionDisconnected {
        session_id: String,
    },
    DefaultDeviceChanged,
    /// 切换默认输出设备的冷却结束，执行期间记下的请求。
    SwitchDue,
    /// 设备插拔、启用或禁用，或默认通信设备变化。
    OutputsChanged,
    /// 某个设备在系统设置中被改名。
    DeviceRenamed {
        device_id: String,
    },
    /// 放大线程出错退出（不是被要求停止）。
    EngineStopped,
    /// 麦克风静音或音量变化。
    MicChanged,
    /// 默认录音设备或默认通信录音设备变化。
    MicsChanged,
}

/// 读取由 COM 分配的字符串并释放内存。
///
/// # Safety
/// `p` 必须是 `CoTaskMemAlloc` 分配的以 0 结尾的字符串，调用后不能再使用。
pub(crate) unsafe fn take_pwstr(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { p.to_string() }.unwrap_or_default();
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

/// Windows 音频服务（audiosrv）是否在运行。只查询状态，普通权限即可。查不到时按在运行处理，免得误报。
pub fn service_running() -> bool {
    use windows::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
        SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS,
    };
    use windows_core::w;
    // SAFETY: 句柄只在本函数内使用，用完关闭。
    unsafe {
        let Ok(manager) = OpenSCManagerW(None, None, SC_MANAGER_CONNECT) else {
            return true;
        };
        let running = match OpenServiceW(manager, w!("audiosrv"), SERVICE_QUERY_STATUS) {
            Ok(service) => {
                let mut status = SERVICE_STATUS::default();
                let queried = QueryServiceStatus(service, &mut status).is_ok();
                let _ = CloseServiceHandle(service);
                !queried || status.dwCurrentState == SERVICE_RUNNING
            }
            Err(_) => true,
        };
        let _ = CloseServiceHandle(manager);
        running
    }
}
