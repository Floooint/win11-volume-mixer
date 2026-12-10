//! 音量渐变（设置“音量渐变”）：音量逐渐变到目标值，不一下子跳过去。音频线程按 `TICK` 分步写入，
//! 见 `thread.rs` 的 `fades`。

use std::time::{Duration, Instant};

use super::types::VolumeState;

/// 两次写入的间隔。
pub const TICK: Duration = Duration::from_millis(15);

pub struct Fade {
    from: f32,
    to: f32,
    start: Instant,
    duration: Duration,
    /// 静音：降到 0 后静音，再把音量写回这个值，取消静音时还是原来的音量。
    pub mute_restore: Option<f32>,
}

impl Fade {
    pub fn new(from: f32, to: f32, duration: Duration, now: Instant) -> Self {
        Self {
            from,
            to,
            start: now,
            duration,
            mute_restore: None,
        }
    }

    /// 从 `from` 降到 0 后静音，音量写回 `restore`。
    pub fn to_mute(from: f32, restore: f32, duration: Duration, now: Instant) -> Self {
        Self {
            mute_restore: Some(restore),
            ..Self::new(from, 0.0, duration, now)
        }
    }

    /// 此刻应写入的音量。两头慢、中间快（smoothstep），开始和结束时听不出突变。
    pub fn value(&self, now: Instant) -> f32 {
        let t = (now.saturating_duration_since(self.start).as_secs_f32()
            / self.duration.as_secs_f32())
        .min(1.0);
        self.from + (self.to - self.from) * t * t * (3.0 - 2.0 * t)
    }

    pub fn is_done(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.start) >= self.duration
    }

    /// 渐变结束后的音量。
    pub fn end_volume(&self) -> f32 {
        self.mute_restore.unwrap_or(self.to)
    }

    /// 不渐变的修改（拖动、滚轮）在渐变途中只改终点，时间不变：按下音量条后稍一拖动，不会从半路跳过去。
    /// 静音途中改的是静音后写回的音量。
    pub fn retarget(&mut self, volume: f32) {
        match &mut self.mute_restore {
            Some(restore) => *restore = volume,
            None => self.to = volume,
        }
    }

    /// 把实际状态改成前端该看到的：渐变结束后的音量，静音途中已算静音。
    pub fn show(&self, state: &mut VolumeState) {
        state.volume = self.end_volume();
        state.muted |= self.mute_restore.is_some();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: Duration = Duration::from_millis(200);

    #[test]
    fn 从起点平滑变到终点() {
        let now = Instant::now();
        let fade = Fade::new(0.2, 0.6, D, now);
        assert_eq!(fade.value(now), 0.2);
        assert!((fade.value(now + D / 2) - 0.4).abs() < 1e-6);
        assert_eq!(fade.value(now + D), 0.6);
        assert_eq!(fade.value(now + D * 2), 0.6, "超时后停在终点");
        assert!(!fade.is_done(now + D / 2));
        assert!(fade.is_done(now + D));
    }

    #[test]
    fn 改终点不改时间() {
        let now = Instant::now();
        let mut fade = Fade::new(0.0, 1.0, D, now);
        fade.retarget(0.5);
        assert_eq!(fade.value(now + D), 0.5);
        assert!(fade.is_done(now + D));
    }

    #[test]
    fn 静音途中显示为静音和原音量() {
        let now = Instant::now();
        let mut fade = Fade::to_mute(0.8, 0.8, D, now);
        assert_eq!(fade.value(now + D), 0.0);
        let mut state = VolumeState {
            volume: 0.3,
            muted: false,
        };
        fade.show(&mut state);
        assert_eq!(
            state,
            VolumeState {
                volume: 0.8,
                muted: true
            }
        );
        // 途中改音量：改的是静音后写回的值，仍然降到 0。
        fade.retarget(0.5);
        assert_eq!(fade.end_volume(), 0.5);
        assert_eq!(fade.value(now + D), 0.0);
    }
}
