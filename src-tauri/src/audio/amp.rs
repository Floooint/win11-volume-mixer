//! 增幅器的放大线程：用进程回环录下一个进程（及其子进程）的声音，乘增益、限幅后播放到指定输出设备。
//! 做法和实测见 `prototypes/amp-cli/README.md`。
//!
//! 每个放大中的进程一个线程，线程自己初始化 COM（MTA），录音、播放用的 `IAudioClient` 只在这个线程上
//! 创建和使用，不碰音频线程的会话对象。压低原声、决定放大哪些进程由音频线程负责（`thread.rs`）。

use std::mem::ManuallyDrop;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDIOCLIENT_ACTIVATION_PARAMS,
    AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, ActivateAudioInterfaceAsync,
    IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
    IActivateAudioInterfaceCompletionHandler_Impl, IAudioCaptureClient, IAudioClient,
    IAudioRenderClient, IAudioSessionControl2, IAudioSessionManager2, IMMDevice,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    BLOB, CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
    CoUninitialize, IAgileObject, IAgileObject_Impl,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;
use windows_core::{Error, HRESULT, HSTRING, IUnknown, Interface, Ref, Result, implement};

use super::Msg;
use super::limiter::{Limiter, LimiterMode};

/// `WAVE_FORMAT_IEEE_FLOAT`，不为一个常量引入 `Win32_Media_Multimedia`。
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
/// 播放缓冲区长度。实测缓冲 20–100 ms 对延迟影响不大，主要是音频引擎内部的流水线（原型 README）。
const RENDER_BUFFER_MS: u32 = 40;
/// 开始播放前先填入的静音，防止刚开始时缓冲区放空出现断续。
const PREFILL_MS: u32 = 10;
/// 播放缓冲区放不下、排队等下次写入的最长时间，超出时丢掉最旧的。
const PENDING_MAX_MS: u32 = 200;
/// 等录音数据的超时：同时也是检查停止、增益变化的间隔。
const WAIT_MS: u32 = 20;

/// 一个放大中的进程。析构时停止线程并等它结束。
pub struct Engine {
    pub device_id: String,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

struct Shared {
    stop: AtomicBool,
    /// 线程已退出（出错，如设备被拔出）。
    done: AtomicBool,
    gain: AtomicU32,
    mode: AtomicU8,
}

fn mode_to_u8(mode: LimiterMode) -> u8 {
    match mode {
        LimiterMode::Lookahead => 0,
        LimiterMode::Soft => 1,
        LimiterMode::None => 2,
    }
}

fn mode_from_u8(value: u8) -> LimiterMode {
    match value {
        1 => LimiterMode::Soft,
        2 => LimiterMode::None,
        _ => LimiterMode::Lookahead,
    }
}

impl Engine {
    /// 线程出错退出时往 `notify` 发 `Msg::EngineStopped`，音频线程据此还原这个应用的原声。
    pub fn start(
        pid: u32,
        device_id: String,
        gain: f32,
        mode: LimiterMode,
        notify: Sender<Msg>,
    ) -> Self {
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            done: AtomicBool::new(false),
            gain: AtomicU32::new(gain.to_bits()),
            mode: AtomicU8::new(mode_to_u8(mode)),
        });
        let thread_shared = shared.clone();
        let thread_device = device_id.clone();
        let thread = thread::Builder::new()
            .name(format!("amp-{pid}"))
            .spawn(move || {
                run(pid, &thread_device, &thread_shared);
                if !thread_shared.stop.load(Ordering::Relaxed) {
                    let _ = notify.send(Msg::EngineStopped);
                }
            })
            .map_err(|e| eprintln!("[amp] 无法创建放大线程：{e}"))
            .ok();
        if thread.is_none() {
            shared.done.store(true, Ordering::Relaxed);
        }
        Self {
            device_id,
            shared,
            thread,
        }
    }

    pub fn set(&self, gain: f32, mode: LimiterMode) {
        self.shared.gain.store(gain.to_bits(), Ordering::Relaxed);
        self.shared.mode.store(mode_to_u8(mode), Ordering::Relaxed);
    }

    pub fn is_done(&self) -> bool {
        self.shared.done.load(Ordering::Relaxed)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run(pid: u32, device_id: &str, shared: &Shared) {
    if let Err(e) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
        eprintln!("[amp] COM 初始化失败：{e}");
    } else {
        eprintln!("[amp] 开始放大 PID {pid}");
        if let Err(e) = pump(pid, device_id, shared) {
            eprintln!("[amp] 放大 PID {pid} 中止：{e}");
        }
        unsafe { CoUninitialize() };
    }
    shared.done.store(true, Ordering::Relaxed);
}

fn pump(pid: u32, device_id: &str, shared: &Shared) -> Result<()> {
    let device = unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        enumerator.GetDevice(&HSTRING::from(device_id))?
    };
    let format = Format::of(&device)?;
    let channels = format.channels as usize;
    let capture = Capture::process_loopback(pid, format)?;
    let render = Render::open(&device, format)?;

    let mut mode = mode_from_u8(shared.mode.load(Ordering::Relaxed));
    let mut limiter = Limiter::new(
        mode,
        channels,
        format.rate,
        f32::from_bits(shared.gain.load(Ordering::Relaxed)),
    );
    render.write(&vec![
        0.0;
        (format.rate * PREFILL_MS / 1000) as usize * channels
    ])?;
    render.start()?;
    reset_self(&device);
    capture.start()?;

    // 播放缓冲区放不下的部分先排队，下次再写。
    let mut pending: Vec<f32> = Vec::new();
    let pending_max = (format.rate * PENDING_MAX_MS / 1000) as usize * channels;
    while !shared.stop.load(Ordering::Relaxed) {
        capture.wait(if pending.is_empty() { WAIT_MS } else { 1 });
        let new_mode = mode_from_u8(shared.mode.load(Ordering::Relaxed));
        let gain = f32::from_bits(shared.gain.load(Ordering::Relaxed));
        if new_mode != mode {
            mode = new_mode;
            limiter = Limiter::new(mode, channels, format.rate, gain);
        } else {
            limiter.set_gain(gain);
        }
        while let Some(mut samples) = capture.read()? {
            limiter.process(&mut samples);
            pending.extend_from_slice(&samples);
        }
        let written = render.write(&pending)?;
        pending.drain(..written * channels);
        if pending.len() > pending_max {
            pending.drain(..pending.len() - pending_max);
        }
    }
    Ok(())
}

/// 100 纳秒为单位的时长。
fn hns(ms: u32) -> i64 {
    i64::from(ms) * 10_000
}

/// 32 位浮点、交错排列的 PCM 格式，播放和录音都用它。采样率、声道数取播放设备的混音格式。
#[derive(Clone, Copy)]
struct Format {
    rate: u32,
    channels: u16,
}

impl Format {
    fn of(device: &IMMDevice) -> Result<Self> {
        unsafe {
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            let mix = client.GetMixFormat()?;
            let wave = std::ptr::read_unaligned(mix);
            CoTaskMemFree(Some(mix as _));
            Ok(Self {
                rate: wave.nSamplesPerSec,
                channels: wave.nChannels,
            })
        }
    }

    fn wave(&self) -> WAVEFORMATEX {
        let block = self.channels * 4;
        WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
            nChannels: self.channels,
            nSamplesPerSec: self.rate,
            nAvgBytesPerSec: self.rate * u32::from(block),
            nBlockAlign: block,
            wBitsPerSample: 32,
            cbSize: 0,
        }
    }
}

struct Render {
    client: IAudioClient,
    render: IAudioRenderClient,
    buffer_frames: u32,
    channels: usize,
}

impl Render {
    fn open(device: &IMMDevice, format: Format) -> Result<Self> {
        unsafe {
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                hns(RENDER_BUFFER_MS),
                0,
                &format.wave(),
                None,
            )?;
            Ok(Self {
                buffer_frames: client.GetBufferSize()?,
                render: client.GetService()?,
                client,
                channels: usize::from(format.channels),
            })
        }
    }

    fn start(&self) -> Result<()> {
        unsafe { self.client.Start() }
    }

    /// 写入尽可能多的帧，返回实际写入的帧数（缓冲区满时会少于输入）。
    fn write(&self, samples: &[f32]) -> Result<usize> {
        let queued = unsafe { self.client.GetCurrentPadding()? };
        let free = self.buffer_frames.saturating_sub(queued) as usize;
        let frames = (samples.len() / self.channels).min(free);
        if frames == 0 {
            return Ok(0);
        }
        // SAFETY: GetBuffer 返回至少 `frames` 帧的可写缓冲区，写完立即释放。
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

/// 只录指定进程（及其子进程）声音的回环录音流。实测能录到进程在任意输出设备上的声音，
/// 录到的是乘过会话音量之后的声音（原型 README）。
struct Capture {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: HANDLE,
    channels: usize,
}

impl Capture {
    fn process_loopback(pid: u32, format: Format) -> Result<Self> {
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
            if let Err(e) = client.SetEventHandle(event) {
                let _ = CloseHandle(event);
                return Err(e);
            }
            Ok(Self {
                capture: client.GetService()?,
                client,
                event,
                channels: usize::from(format.channels),
            })
        }
    }

    fn start(&self) -> Result<()> {
        unsafe { self.client.Start() }
    }

    fn wait(&self, timeout_ms: u32) -> bool {
        unsafe { WaitForSingleObject(self.event, timeout_ms) == WAIT_OBJECT_0 }
    }

    /// 取一包数据，没有数据时返回 `None`。
    fn read(&self) -> Result<Option<Vec<f32>>> {
        unsafe {
            if self.capture.GetNextPacketSize()? == 0 {
                return Ok(None);
            }
            let mut data = std::ptr::null_mut();
            let mut frames = 0;
            let mut flags = 0;
            self.capture
                .GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
            let len = frames as usize * self.channels;
            let samples = if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                vec![0.0; len]
            } else {
                // SAFETY: 缓冲区含 `frames` 帧浮点采样，在 ReleaseBuffer 之前有效。
                std::slice::from_raw_parts(data as *const f32, len).to_vec()
            };
            self.capture.ReleaseBuffer(frames)?;
            Ok(Some(samples))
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
    // PROPVARIANT 析构时会调 PropVariantClear 释放 blob，而 blob 指向栈上的 params，所以不能让它析构。
    let mut prop = ManuallyDrop::new(PROPVARIANT::default());
    // SAFETY: 只写入 VT_BLOB 和指向 `params` 的 blob，`params` 活到激活完成之后。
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

/// Windows 按程序路径记住会话的音量和静音：用户在音量合成器里调低或静音过本程序，放大后的声音就跟着
/// 变小或听不到（原型踩过的坑）。主面板不显示本程序，调不回来，所以这里把本程序在该设备上的会话
/// 设回 100%、取消静音。
fn reset_self(device: &IMMDevice) {
    let result = (|| -> Result<()> {
        let pid = std::process::id();
        unsafe {
            let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
            let sessions = manager.GetSessionEnumerator()?;
            for i in 0..sessions.GetCount()? {
                let control: IAudioSessionControl2 = sessions.GetSession(i)?.cast()?;
                if control.GetProcessId().ok() != Some(pid) {
                    continue;
                }
                let volume: ISimpleAudioVolume = control.cast()?;
                if volume.GetMute()?.as_bool() {
                    volume.SetMute(false, std::ptr::null())?;
                    eprintln!("[amp] 本程序的播放会话被静音了，已取消");
                }
                if volume.GetMasterVolume()? < 1.0 {
                    volume.SetMasterVolume(1.0, std::ptr::null())?;
                    eprintln!("[amp] 本程序的播放会话音量不是 100%，已设回");
                }
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("[amp] 无法检查本程序的会话音量：{e}");
    }
}
