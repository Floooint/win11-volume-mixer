//! WASAPI 封装：默认设备播放、进程回环录音、按 PID 调会话音量。
//!
//! 所有函数都要求调用线程已初始化 COM（MTA）。

use std::mem::ManuallyDrop;
use std::sync::mpsc;
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, IAudioClient3, IAudioRenderClient, IAudioSessionControl2,
    IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX, eConsole, eRender,
};
use windows::Win32::Media::Multimedia::WAVE_FORMAT_IEEE_FLOAT;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    BLOB, CLSCTX_ALL, CoCreateInstance, CoTaskMemFree, IAgileObject, IAgileObject_Impl,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;
use windows_core::{Error, HRESULT, IUnknown, Interface, Ref, Result, implement};

/// 100 纳秒为单位的时长。
fn hns(ms: u32) -> i64 {
    i64::from(ms) * 10_000
}

/// 32 位浮点、交错排列的 PCM 格式。播放和录音都用它，省去格式转换。
#[derive(Clone, Copy, Debug)]
pub struct Format {
    pub rate: u32,
    pub channels: u16,
}

impl Format {
    /// 取默认输出设备混音格式的采样率和声道数。
    pub fn of_default_device() -> Result<Self> {
        unsafe {
            let client: IAudioClient = default_device()?.Activate(CLSCTX_ALL, None)?;
            let mix = client.GetMixFormat()?;
            let wave = std::ptr::read_unaligned(mix);
            CoTaskMemFree(Some(mix as _));
            Ok(Self {
                rate: wave.nSamplesPerSec,
                channels: wave.nChannels,
            })
        }
    }

    pub fn channels(&self) -> usize {
        usize::from(self.channels)
    }

    fn wave(&self) -> WAVEFORMATEX {
        let block = self.channels * 4;
        WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
            nChannels: self.channels,
            nSamplesPerSec: self.rate,
            nAvgBytesPerSec: self.rate * u32::from(block),
            nBlockAlign: block,
            wBitsPerSample: 32,
            cbSize: 0,
        }
    }
}

fn default_device() -> Result<IMMDevice> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
    }
}

/// 默认输出设备上的一个共享模式播放流。
pub struct Render {
    client: IAudioClient,
    render: IAudioRenderClient,
    buffer_frames: u32,
    channels: usize,
}

impl Render {
    pub fn open(format: Format, buffer_ms: u32) -> Result<Self> {
        unsafe {
            let client: IAudioClient = default_device()?.Activate(CLSCTX_ALL, None)?;
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                hns(buffer_ms),
                0,
                &format.wave(),
                None,
            )?;
            Ok(Self {
                buffer_frames: client.GetBufferSize()?,
                render: client.GetService()?,
                client,
                channels: format.channels(),
            })
        }
    }

    /// 用 IAudioClient3 以驱动支持的最小引擎周期打开，返回 (播放流, 最小周期帧数, 默认周期帧数)。
    /// 注意：这会把整个设备的引擎周期改小，影响所有应用，流关闭后恢复。
    pub fn open_low_latency(format: Format) -> Result<(Self, u32, u32)> {
        unsafe {
            let client: IAudioClient3 = default_device()?.Activate(CLSCTX_ALL, None)?;
            let wave = format.wave();
            let (mut default, mut fundamental, mut min, mut max) = (0, 0, 0, 0);
            client.GetSharedModeEnginePeriod(
                &wave,
                &mut default,
                &mut fundamental,
                &mut min,
                &mut max,
            )?;
            client.InitializeSharedAudioStream(0, min, &wave, None)?;
            let render = Self {
                buffer_frames: client.GetBufferSize()?,
                render: client.GetService()?,
                client: client.cast()?,
                channels: format.channels(),
            };
            Ok((render, min, default))
        }
    }

    pub fn buffer_frames(&self) -> u32 {
        self.buffer_frames
    }

    pub fn start(&self) -> Result<()> {
        unsafe { self.client.Start() }
    }

    /// 已写入、还没被音频引擎取走的帧数。
    pub fn queued(&self) -> Result<u32> {
        unsafe { self.client.GetCurrentPadding() }
    }

    /// 写入尽可能多的帧，返回实际写入的帧数（缓冲区满时会少于输入）。
    pub fn write(&self, samples: &[f32]) -> Result<usize> {
        let free = (self.buffer_frames - self.queued()?) as usize;
        let frames = (samples.len() / self.channels).min(free);
        if frames == 0 {
            return Ok(0);
        }
        unsafe {
            let data = self.render.GetBuffer(frames as u32)? as *mut f32;
            std::ptr::copy_nonoverlapping(samples.as_ptr(), data, frames * self.channels);
            self.render.ReleaseBuffer(frames as u32, 0)?;
        }
        Ok(frames)
    }
}

impl Drop for Render {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

/// 录到的一包音频。
pub struct Packet {
    pub samples: Vec<f32>,
    /// 第一帧被音频引擎混音的时刻，QPC 换算成 100 纳秒。
    pub qpc: u64,
    /// 引擎报告这一包前丢过数据（录音端卡顿）。
    pub discontinuity: bool,
}

/// 只录指定进程（及其子进程）声音的回环录音流。
pub struct Capture {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: HANDLE,
    channels: usize,
}

impl Capture {
    pub fn process_loopback(pid: u32, format: Format) -> Result<Self> {
        let client = activate_process_loopback(pid)?;
        unsafe {
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
                hns(20),
                0,
                &format.wave(),
                None,
            )?;
            let event = CreateEventW(None, false, false, None)?;
            client.SetEventHandle(event)?;
            Ok(Self {
                capture: client.GetService()?,
                client,
                event,
                channels: format.channels(),
            })
        }
    }

    pub fn start(&self) -> Result<()> {
        unsafe { self.client.Start() }
    }

    /// 等新数据，超时返回 false。
    pub fn wait(&self, timeout_ms: u32) -> bool {
        unsafe { WaitForSingleObject(self.event, timeout_ms) == WAIT_OBJECT_0 }
    }

    /// 取一包数据，没有数据时返回 None。
    pub fn read(&self) -> Result<Option<Packet>> {
        unsafe {
            if self.capture.GetNextPacketSize()? == 0 {
                return Ok(None);
            }
            let mut data = std::ptr::null_mut();
            let mut frames = 0;
            let mut flags = 0;
            let mut qpc = 0;
            self.capture
                .GetBuffer(&mut data, &mut frames, &mut flags, None, Some(&mut qpc))?;
            let len = frames as usize * self.channels;
            let samples = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                vec![0.0; len]
            } else {
                std::slice::from_raw_parts(data as *const f32, len).to_vec()
            };
            self.capture.ReleaseBuffer(frames)?;
            Ok(Some(Packet {
                samples,
                qpc,
                discontinuity: flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0,
            }))
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
            let _ = CloseHandle(self.event);
        }
    }
}

/// 进程回环只能通过 `ActivateAudioInterfaceAsync` 激活，这里同步等它完成。
fn activate_process_loopback(pid: u32) -> Result<IAudioClient> {
    let params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    // PROPVARIANT 析构时会调 PropVariantClear 释放 blob，而 blob 指向栈上的 params，
    // 所以不能让它析构。
    let mut prop = ManuallyDrop::new(PROPVARIANT::default());
    unsafe {
        let inner = &mut *prop.Anonymous.Anonymous;
        inner.vt = VT_BLOB;
        inner.Anonymous.blob = BLOB {
            cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
            pBlobData: &params as *const _ as *mut u8,
        };
    }

    let (tx, rx) = mpsc::channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Activated(tx).into();
    let operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )?
    };
    if rx.recv_timeout(Duration::from_secs(5)).is_err() {
        return Err(Error::new(
            HRESULT(0x8000_000A_u32 as i32),
            "激活进程回环超时",
        ));
    }

    let mut result = HRESULT(0);
    let mut unknown: Option<IUnknown> = None;
    unsafe { operation.GetActivateResult(&mut result, &mut unknown)? };
    result.ok()?;
    unknown
        .ok_or_else(|| Error::new(HRESULT(0x8000_4005_u32 as i32), "激活结果为空"))?
        .cast()
}

/// 激活完成回调。文档要求回调对象是 agile 的，否则激活会失败。
#[implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
struct Activated(mpsc::Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(
        &self,
        _operation: Ref<IActivateAudioInterfaceAsyncOperation>,
    ) -> Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

impl IAgileObject_Impl for Activated_Impl {}

/// 指定进程在默认输出设备上的所有会话的音量控制。
pub fn sessions_of(pid: u32) -> Result<Vec<ISimpleAudioVolume>> {
    let mut found = Vec::new();
    unsafe {
        let manager: IAudioSessionManager2 = default_device()?.Activate(CLSCTX_ALL, None)?;
        let sessions = manager.GetSessionEnumerator()?;
        for i in 0..sessions.GetCount()? {
            let control: IAudioSessionControl2 = sessions.GetSession(i)?.cast()?;
            if control.GetProcessId().ok() == Some(pid) {
                found.push(control.cast()?);
            }
        }
    }
    Ok(found)
}

/// 会话的音量和静音状态。
#[derive(Clone, Copy, Debug)]
pub struct SessionState {
    pub volume: f32,
    pub mute: bool,
}

pub fn get_state(volume: &ISimpleAudioVolume) -> Result<SessionState> {
    unsafe {
        Ok(SessionState {
            volume: volume.GetMasterVolume()?,
            mute: volume.GetMute()?.as_bool(),
        })
    }
}

pub fn set_state(volume: &ISimpleAudioVolume, state: SessionState) -> Result<()> {
    unsafe {
        volume.SetMasterVolume(state.volume, std::ptr::null())?;
        volume.SetMute(state.mute, std::ptr::null())
    }
}
