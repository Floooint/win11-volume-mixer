//! 默认输出设备、系统总音量，各输出设备上的会话来源，以及设备变化通知。

use std::sync::mpsc::Sender;

use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{ERROR_NOT_FOUND, PROPERTYKEY};
use windows::Win32::Media::Audio::Endpoints::{
    IAudioEndpointVolume, IAudioEndpointVolumeCallback, IAudioEndpointVolumeCallback_Impl,
};
use windows::Win32::Media::Audio::{
    AUDIO_VOLUME_NOTIFICATION_DATA, DEVICE_STATE, DEVICE_STATE_ACTIVE, EDataFlow, ERole,
    IAudioSessionManager2, IAudioSessionNotification, IMMDevice, IMMDeviceEnumerator,
    IMMNotificationClient, IMMNotificationClient_Impl, eCapture, eCommunications, eConsole,
    eMultimedia, eRender,
};
use windows::Win32::System::Com::{CLSCTX_ALL, STGM_READ};
use windows_core::{PCWSTR, Result, implement};

use super::session::SessionNotifier;
use super::types::VolumeState;
use super::{EVENT_CONTEXT, Msg, take_pwstr};

pub struct Device {
    pub id: String,
    pub name: String,
    endpoint: IAudioEndpointVolume,
    volume_callback: IAudioEndpointVolumeCallback,
}

impl Device {
    /// 打开当前默认输出设备；没有任何输出设备时返回 `None`。
    pub fn open_default(
        enumerator: &IMMDeviceEnumerator,
        tx: &Sender<Msg>,
    ) -> Result<Option<Self>> {
        let device = match unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eConsole) } {
            Ok(device) => device,
            Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => return Ok(None),
            Err(e) => return Err(e),
        };

        let id = unsafe { take_pwstr(device.GetId()?) };
        let name = friendly_name(&device)
            .unwrap_or_else(|_| crate::strings::t().names.unknown_device.clone());
        let endpoint: IAudioEndpointVolume = unsafe { device.Activate(CLSCTX_ALL, None)? };

        let volume_callback: IAudioEndpointVolumeCallback =
            VolumeCallback { tx: tx.clone() }.into();
        unsafe { endpoint.RegisterControlChangeNotify(&volume_callback)? };

        Ok(Some(Self {
            id,
            name,
            endpoint,
            volume_callback,
        }))
    }

    pub fn master(&self) -> Result<VolumeState> {
        unsafe {
            Ok(VolumeState {
                volume: self.endpoint.GetMasterVolumeLevelScalar()?,
                muted: self.endpoint.GetMute()?.as_bool(),
            })
        }
    }

    pub fn set_master_volume(&self, volume: f32) -> Result<()> {
        unsafe {
            self.endpoint
                .SetMasterVolumeLevelScalar(volume, &EVENT_CONTEXT)
        }
    }

    pub fn set_master_mute(&self, muted: bool) -> Result<()> {
        unsafe { self.endpoint.SetMute(muted, &EVENT_CONTEXT) }
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = unsafe {
            self.endpoint
                .UnregisterControlChangeNotify(&self.volume_callback)
        };
    }
}

/// 一个输出设备上的会话及新会话通知。除了默认设备，给应用另选了输出设备（系统设置或应用自己选的）时，
/// 应用的会话在那个设备上，也要从这里列出。
pub struct SessionSource {
    pub device_id: String,
    pub sessions: IAudioSessionManager2,
    notifier: IAudioSessionNotification,
}

impl SessionSource {
    /// 注册新会话通知后，必须调用一次 `GetSessionEnumerator`，通知才会开始触发。
    pub fn open(device: &IMMDevice, device_id: String, tx: &Sender<Msg>) -> Result<Self> {
        let sessions: IAudioSessionManager2 = unsafe { device.Activate(CLSCTX_ALL, None)? };
        let notifier: IAudioSessionNotification = SessionNotifier { tx: tx.clone() }.into();
        unsafe { sessions.RegisterSessionNotification(&notifier)? };
        Ok(Self {
            device_id,
            sessions,
            notifier,
        })
    }
}

impl Drop for SessionSource {
    fn drop(&mut self) {
        let _ = unsafe { self.sessions.UnregisterSessionNotification(&self.notifier) };
    }
}

/// 所有可用的输出设备（不含已断开、已禁用的）及其标识。单个设备读取失败（通常是刚好被拔出）只跳过它。
pub fn active_outputs(enumerator: &IMMDeviceEnumerator) -> Result<Vec<(String, IMMDevice)>> {
    let collection = unsafe { enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)? };
    let count = unsafe { collection.GetCount()? };
    Ok((0..count)
        .filter_map(|i| {
            let device = unsafe { collection.Item(i) }.ok()?;
            let id = unsafe { take_pwstr(device.GetId().ok()?) };
            Some((id, device))
        })
        .collect())
}

pub fn friendly_name(device: &IMMDevice) -> Result<String> {
    unsafe {
        let store = device.OpenPropertyStore(STGM_READ)?;
        let value = store.GetValue(&PKEY_Device_FriendlyName)?;
        Ok(value.to_string())
    }
}

/// 系统总音量变化回调，运行在系统线程上。
#[implement(IAudioEndpointVolumeCallback)]
struct VolumeCallback {
    tx: Sender<Msg>,
}

impl IAudioEndpointVolumeCallback_Impl for VolumeCallback_Impl {
    fn OnNotify(&self, data: *mut AUDIO_VOLUME_NOTIFICATION_DATA) -> Result<()> {
        if let Some(data) = unsafe { data.as_ref() } {
            let _ = self.tx.send(Msg::MasterChanged {
                is_self: data.guidEventContext == EVENT_CONTEXT,
            });
        }
        Ok(())
    }
}

/// 设备变化回调。按文档要求，这里不调用任何 Core Audio 接口。
#[implement(IMMNotificationClient)]
pub struct DeviceNotifier {
    pub tx: Sender<Msg>,
}

impl IMMNotificationClient_Impl for DeviceNotifier_Impl {
    // 设备插拔、启用或禁用：输出设备列表需要更新。
    fn OnDeviceStateChanged(&self, _device_id: &PCWSTR, _state: DEVICE_STATE) -> Result<()> {
        let _ = self.tx.send(Msg::OutputsChanged);
        Ok(())
    }

    fn OnDeviceAdded(&self, _device_id: &PCWSTR) -> Result<()> {
        let _ = self.tx.send(Msg::OutputsChanged);
        Ok(())
    }

    fn OnDeviceRemoved(&self, _device_id: &PCWSTR) -> Result<()> {
        let _ = self.tx.send(Msg::OutputsChanged);
        Ok(())
    }

    fn OnDefaultDeviceChanged(
        &self,
        flow: EDataFlow,
        role: ERole,
        _device_id: &PCWSTR,
    ) -> Result<()> {
        // 每个角色都会各通知一次，只在 eConsole 时重建；通信设备变化只需更新输出设备列表。
        if flow == eRender && role == eConsole {
            let _ = self.tx.send(Msg::DefaultDeviceChanged);
        } else if flow == eRender && role == eCommunications {
            let _ = self.tx.send(Msg::OutputsChanged);
        } else if flow == eCapture && role != eMultimedia {
            let _ = self.tx.send(Msg::MicsChanged);
        }
        Ok(())
    }

    fn OnPropertyValueChanged(&self, device_id: &PCWSTR, key: &PROPERTYKEY) -> Result<()> {
        // 设备在系统设置中被改名。其他属性变化很频繁，不处理。
        if *key == PKEY_Device_FriendlyName {
            let device_id = unsafe { device_id.to_string() }.unwrap_or_default();
            let _ = self.tx.send(Msg::DeviceRenamed { device_id });
        }
        Ok(())
    }
}
