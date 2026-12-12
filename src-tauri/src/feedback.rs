//! 调节系统音量后的提示音，与 Windows 自带音量面板的反馈一致；以及麦克风静音快捷键的提示音。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::Win32::System::Diagnostics::Debug::MessageBeep;
use windows::Win32::UI::WindowsAndMessaging::MB_OK;

/// 两次提示音的最小间隔。连续调节（拖动、滚轮）时不会响个不停。
const MIN_INTERVAL: Duration = Duration::from_millis(120);

#[derive(Default)]
pub struct Feedback {
    last: Mutex<Option<Instant>>,
}

impl Feedback {
    /// 播放系统“默认提示音”。它按当前系统音量播放，所以音量越大声音越响，
    /// 用户由此感知现在的音量大小。
    pub fn play(&self) {
        let Ok(mut last) = self.last.lock() else {
            return;
        };
        if last.is_some_and(|t| t.elapsed() < MIN_INTERVAL) {
            return;
        }
        *last = Some(Instant::now());
        // SAFETY: MessageBeep 只是请求系统异步播放声音，没有内存安全前提。
        if let Err(e) = unsafe { MessageBeep(MB_OK) } {
            eprintln!("[feedback] 播放提示音失败：{e}");
        }
    }
}

/// 麦克风静音快捷键的提示音：静音、取消静音各用一种系统自带的声音，一听就能分清。
pub fn play_mic(muted: bool) {
    use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT};
    use windows_core::HSTRING;

    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let file = if muted {
        "Speech Off.wav"
    } else {
        "Speech On.wav"
    };
    let path = HSTRING::from(format!(r"{root}\Media\{file}"));
    // SAFETY: 路径字符串在调用期间有效。
    let played = unsafe { PlaySoundW(&path, None, SND_FILENAME | SND_ASYNC | SND_NODEFAULT) };
    if !played.as_bool() {
        eprintln!("[feedback] 播放麦克风提示音失败：{file}");
    }
}
