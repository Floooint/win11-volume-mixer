//! 麦克风静音（快捷键和托盘菜单用）：默认录音设备和默认通信设备一起切，是同一个设备时只打开一次，
//! 免得通话软件用的通信设备漏掉（2026-12-12 用户决定）。

use std::sync::mpsc::Sender;

use windows::Win32::Foundation::ERROR_NOT_FOUND;
use windows::Win32::Media::Audio::Endpoints::{
    IAudioEndpointVolume, IAudioEndpointVolumeCallback, IAudioEndpointVolumeCallback_Impl,
};
use windows::Win32::Media::Audio::{
    AUDIO_VOLUME_NOTIFICATION_DATA, IMMDeviceEnumerator, eCapture, eCommunications, eConsole,
};
use windows::Win32::System::Com::CLSCTX_ALL;
use windows_core::{Result, implement};

use super::{EVENT_CONTEXT, Msg, take_pwstr};

struct Mic {
    endpoint: IAudioEndpointVolume,
    callback: IAudioEndpointVolumeCallback,
}

#[derive(Default)]
pub struct Mics(Vec<Mic>);

impl Mics {
    /// 打开两个默认录音设备。某个角色打不开（没有麦克风、刚好被拔出）时跳过它。
    pub fn open(enumerator: &IMMDeviceEnumerator, tx: &Sender<Msg>) -> Self {
        let mut ids = Vec::new();
        let mut mics = Vec::new();
        for role in [eConsole, eCommunications] {
            let opened = (|| -> Result<Option<(String, Mic)>> {
                let device = match unsafe { enumerator.GetDefaultAudioEndpoint(eCapture, role) } {
                    Ok(device) => device,
                    Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => return Ok(None),
                    Err(e) => return Err(e),
                };
                let id = unsafe { take_pwstr(device.GetId()?) };
                if ids.contains(&id) {
                    return Ok(None);
                }
                let endpoint: IAudioEndpointVolume = unsafe { device.Activate(CLSCTX_ALL, None)? };
                let callback: IAudioEndpointVolumeCallback = MicCallback { tx: tx.clone() }.into();
                unsafe { endpoint.RegisterControlChangeNotify(&callback)? };
                Ok(Some((id, Mic { endpoint, callback })))
            })();
            match opened {
                Ok(Some((id, mic))) => {
                    ids.push(id);
                    mics.push(mic);
                }
                Ok(None) => {}
                Err(e) => eprintln!("[audio] 打开麦克风失败：{e}"),
            }
        }
        Self(mics)
    }

    /// 全部静音时为 `true`；没有麦克风（或都读不到）时为 `None`。
    pub fn muted(&self) -> Option<bool> {
        let states: Vec<bool> = self
            .0
            .iter()
            .filter_map(|m| unsafe { m.endpoint.GetMute() }.ok())
            .map(|b| b.as_bool())
            .collect();
        (!states.is_empty()).then(|| states.iter().all(|&m| m))
    }

    /// 有一个没静音就全部静音，否则全部取消静音。返回切换后的状态，没有麦克风时为 `None`。
    /// 每个都试一遍，有一个成功就算成功，免得前一个出错时后一个没切。
    pub fn toggle(&self) -> Result<Option<bool>> {
        let Some(muted) = self.muted() else {
            return Ok(None);
        };
        let mut first_error = None;
        let mut any_ok = false;
        for mic in &self.0 {
            match unsafe { mic.endpoint.SetMute(!muted, &EVENT_CONTEXT) } {
                Ok(()) => any_ok = true,
                Err(e) => {
                    first_error.get_or_insert(e);
                }
            }
        }
        match first_error {
            Some(e) if !any_ok => Err(e),
            _ => Ok(Some(!muted)),
        }
    }
}

impl Drop for Mic {
    fn drop(&mut self) {
        let _ = unsafe { self.endpoint.UnregisterControlChangeNotify(&self.callback) };
    }
}

/// 麦克风静音或音量变化回调，运行在系统线程上。
#[implement(IAudioEndpointVolumeCallback)]
struct MicCallback {
    tx: Sender<Msg>,
}

impl IAudioEndpointVolumeCallback_Impl for MicCallback_Impl {
    fn OnNotify(&self, _data: *mut AUDIO_VOLUME_NOTIFICATION_DATA) -> Result<()> {
        let _ = self.tx.send(Msg::MicChanged);
        Ok(())
    }
}
