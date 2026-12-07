//! 增益 + 限幅。
//!
//! - `Lookahead`：预读限幅器。先延迟 `lookahead` 帧，提前把增益降下来，
//!   保证输出不超过上限，代价是多出 `lookahead` 帧的延迟。
//! - `Soft`：软削波。没有延迟，超过拐点后平滑压到上限以内，放大很多时会失真。
//! - `None`：只乘增益，超过 1.0 的部分会在后面被硬削波，用来对比。

use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    Lookahead,
    Soft,
    None,
}

/// 输出上限，约 -0.2 dBFS，给后级重采样留一点余量。
const CEILING: f32 = 0.977;
/// 软削波的拐点，之下完全线性。
const SOFT_KNEE: f32 = 0.7;

/// 一段时间内的统计，打印后清零。
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    /// 放大前的峰值。
    pub input_peak: f32,
    /// 输出峰值。
    pub output_peak: f32,
    /// 最小增益与设定增益之比，1.0 表示没有压缩。
    pub min_gain_ratio: f32,
    /// 输出绝对值超过 1.0 的采样数（会被硬削波，听起来就是爆音）。
    pub over: u64,
}

pub struct Limiter {
    mode: Mode,
    channels: usize,
    gain: f32,
    lookahead: usize,
    release: f32,
    /// 延迟线，存放已乘增益、等待输出的采样。
    delay: VecDeque<f32>,
    /// 最近 `lookahead` 帧所需增益的滑动最小值（单调队列：帧序号、所需增益）。
    mins: VecDeque<(u64, f32)>,
    frame: u64,
    /// 经过释放平滑后的增益。
    smoothed: f32,
    /// 对 `smoothed` 做长度为 `lookahead` 的滑动平均，让增益下降时也是平滑的斜坡。
    window: VecDeque<f32>,
    window_sum: f64,
    stats: Stats,
}

impl Limiter {
    /// `gain` 为线性倍数；`lookahead_ms`、`release_ms` 只对 `Lookahead` 有效。
    pub fn new(
        mode: Mode,
        channels: usize,
        rate: u32,
        gain: f32,
        lookahead_ms: f32,
        release_ms: f32,
    ) -> Self {
        let lookahead = if mode == Mode::Lookahead {
            ((lookahead_ms / 1000.0 * rate as f32).round() as usize).max(1)
        } else {
            0
        };
        Self {
            mode,
            channels,
            gain,
            lookahead,
            release: 1.0 - (-1.0 / (release_ms / 1000.0 * rate as f32)).exp(),
            delay: VecDeque::new(),
            mins: VecDeque::new(),
            frame: 0,
            smoothed: 1.0,
            window: VecDeque::new(),
            window_sum: 0.0,
            stats: Stats::new(),
        }
    }

    /// 限幅器带来的延迟（帧）。
    pub fn latency_frames(&self) -> usize {
        self.lookahead.saturating_sub(1)
    }

    pub fn take_stats(&mut self) -> Stats {
        std::mem::replace(&mut self.stats, Stats::new())
    }

    /// 原地处理交错排列的采样，长度必须是声道数的整数倍。
    pub fn process(&mut self, samples: &mut [f32]) {
        for frame in samples.chunks_exact_mut(self.channels) {
            for &s in frame.iter() {
                self.stats.input_peak = self.stats.input_peak.max(s.abs());
            }
            match self.mode {
                Mode::None => frame.iter_mut().for_each(|s| *s *= self.gain),
                Mode::Soft => frame
                    .iter_mut()
                    .for_each(|s| *s = soft_clip(*s * self.gain)),
                Mode::Lookahead => self.lookahead_frame(frame),
            }
            for &s in frame.iter() {
                self.stats.output_peak = self.stats.output_peak.max(s.abs());
                if s.abs() > 1.0 {
                    self.stats.over += 1;
                }
            }
        }
    }

    fn lookahead_frame(&mut self, frame: &mut [f32]) {
        let n = self.lookahead;
        let mut peak = 0.0f32;
        for &s in frame.iter() {
            let v = s * self.gain;
            peak = peak.max(v.abs());
            self.delay.push_back(v);
        }
        let need = if peak > CEILING { CEILING / peak } else { 1.0 };

        // 第 i 帧的 hold = 第 i-n+1..=i 帧所需增益的最小值。
        let i = self.frame;
        self.frame += 1;
        while self.mins.back().is_some_and(|&(_, g)| g >= need) {
            self.mins.pop_back();
        }
        self.mins.push_back((i, need));
        while self.mins.front().is_some_and(|&(j, _)| j + n as u64 <= i) {
            self.mins.pop_front();
        }
        let hold = self.mins.front().map_or(1.0, |&(_, g)| g);

        // 下降立即跟上，回升按释放时间慢慢恢复，所以 smoothed <= hold。
        self.smoothed = if hold < self.smoothed {
            hold
        } else {
            self.smoothed + (hold - self.smoothed) * self.release
        };

        self.window.push_back(self.smoothed);
        self.window_sum += f64::from(self.smoothed);
        if self.window.len() > n {
            self.window_sum -= f64::from(self.window.pop_front().unwrap_or(1.0));
        }
        // 窗口里每个值都 <= 第 i-n+1 帧所需增益，所以平均值也是。
        let gain = (self.window_sum / self.window.len() as f64) as f32;
        self.stats.min_gain_ratio = self.stats.min_gain_ratio.min(gain);

        // 输出第 i-n+1 帧；延迟线没填满前输出静音。
        if self.delay.len() < n * self.channels {
            frame.iter_mut().for_each(|s| *s = 0.0);
            return;
        }
        for s in frame.iter_mut() {
            let v = self.delay.pop_front().unwrap_or(0.0) * gain;
            // 浮点误差的保险，正常不会触发。
            *s = v.clamp(-CEILING, CEILING);
        }
    }
}

impl Stats {
    fn new() -> Self {
        Self {
            min_gain_ratio: 1.0,
            ..Self::default()
        }
    }
}

fn soft_clip(v: f32) -> f32 {
    let a = v.abs();
    if a <= SOFT_KNEE {
        return v;
    }
    let range = CEILING - SOFT_KNEE;
    let shaped = SOFT_KNEE + range * ((a - SOFT_KNEE) / range).tanh();
    shaped.copysign(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    fn sine(freq: f32, amplitude: f32, frames: usize) -> Vec<f32> {
        (0..frames)
            .flat_map(|i| {
                let v = amplitude * (std::f32::consts::TAU * freq * i as f32 / RATE as f32).sin();
                [v, v]
            })
            .collect()
    }

    #[test]
    fn lookahead_never_exceeds_ceiling() {
        for gain in [2.0, 3.0, 4.0] {
            let mut limiter = Limiter::new(Mode::Lookahead, 2, RATE, gain, 2.0, 50.0);
            let mut samples = sine(1000.0, 0.9, RATE as usize);
            // 中间突然来一个满幅脉冲。
            samples[40_000] = 1.0;
            limiter.process(&mut samples);
            let stats = limiter.take_stats();
            assert!(
                stats.output_peak <= CEILING,
                "gain {gain}: {}",
                stats.output_peak
            );
            assert_eq!(stats.over, 0);
        }
    }

    #[test]
    fn lookahead_keeps_quiet_signal_unchanged() {
        let mut limiter = Limiter::new(Mode::Lookahead, 2, RATE, 2.0, 2.0, 50.0);
        let input = sine(440.0, 0.1, 4800);
        let mut output = input.clone();
        limiter.process(&mut output);
        let delay = limiter.latency_frames() * 2;
        for (o, i) in output[delay..].iter().zip(&input) {
            assert!((o - i * 2.0).abs() < 1e-6);
        }
    }

    #[test]
    fn soft_clip_is_bounded_and_monotonic() {
        let mut last = 0.0;
        for i in 0..1000 {
            let v = soft_clip(i as f32 / 100.0);
            assert!(v <= CEILING && v >= last);
            last = v;
        }
        assert_eq!(soft_clip(0.5), 0.5);
    }
}
