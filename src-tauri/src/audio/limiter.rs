//! 增幅器的增益 + 限幅（从 `prototypes/amp-cli/src/limiter.rs` 搬来）。
//!
//! - `Lookahead`：预读限幅器。先延迟 2 ms，提前把增益降下来，保证输出不超过上限。
//! - `Soft`：软削波。没有延迟，超过拐点后平滑压到上限以内，放大很多时会失真。
//! - `None`：只乘增益，超过 1.0 的部分由音频引擎硬削波。

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LimiterMode {
    #[default]
    Lookahead,
    Soft,
    None,
}

/// 输出上限，约 -0.2 dBFS，给后级重采样留一点余量。
const CEILING: f32 = 0.977;
/// 软削波的拐点，之下完全线性。
const SOFT_KNEE: f32 = 0.7;
const LOOKAHEAD_MS: f32 = 2.0;
const RELEASE_MS: f32 = 50.0;
/// 增益变化（拖动增幅条）的平滑时间，免得每次跳变都出一声咔哒。
const GAIN_SMOOTH_MS: f32 = 10.0;

pub struct Limiter {
    mode: LimiterMode,
    channels: usize,
    /// 当前增益，每帧向 `target` 靠近。
    gain: f32,
    target: f32,
    gain_step: f32,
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
}

/// 时间常数为 `ms` 的一阶平滑系数。
fn coefficient(ms: f32, rate: u32) -> f32 {
    1.0 - (-1.0 / (ms / 1000.0 * rate as f32)).exp()
}

impl Limiter {
    /// `gain` 为线性倍数。
    pub fn new(mode: LimiterMode, channels: usize, rate: u32, gain: f32) -> Self {
        let lookahead = if mode == LimiterMode::Lookahead {
            ((LOOKAHEAD_MS / 1000.0 * rate as f32).round() as usize).max(1)
        } else {
            0
        };
        Self {
            mode,
            channels,
            gain,
            target: gain,
            gain_step: coefficient(GAIN_SMOOTH_MS, rate),
            lookahead,
            release: coefficient(RELEASE_MS, rate),
            delay: VecDeque::new(),
            mins: VecDeque::new(),
            frame: 0,
            smoothed: 1.0,
            window: VecDeque::new(),
            window_sum: 0.0,
        }
    }

    pub fn set_gain(&mut self, gain: f32) {
        self.target = gain;
    }

    /// 原地处理交错排列的采样，长度必须是声道数的整数倍。
    pub fn process(&mut self, samples: &mut [f32]) {
        for frame in samples.chunks_exact_mut(self.channels) {
            self.gain += (self.target - self.gain) * self.gain_step;
            let gain = self.gain;
            match self.mode {
                LimiterMode::None => frame.iter_mut().for_each(|s| *s *= gain),
                LimiterMode::Soft => frame.iter_mut().for_each(|s| *s = soft_clip(*s * gain)),
                LimiterMode::Lookahead => self.lookahead_frame(frame),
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

    fn peak(samples: &[f32]) -> f32 {
        samples.iter().fold(0.0, |p, s| p.max(s.abs()))
    }

    #[test]
    fn 预读限幅不超过上限() {
        // 最后一个是最大增幅 1000 倍、原声压到最低 1% 时的增益。
        for gain in [2.0, 3.0, 4.0, 20.0 / 0.03, 1000.0 / 0.01] {
            let mut limiter = Limiter::new(LimiterMode::Lookahead, 2, RATE, gain);
            let mut samples = sine(1000.0, 0.9, RATE as usize);
            // 中间突然来一个满幅脉冲。
            samples[40_000] = 1.0;
            limiter.process(&mut samples);
            assert!(samples.iter().all(|s| s.is_finite()), "gain {gain}");
            assert!(peak(&samples) <= CEILING, "gain {gain}: {}", peak(&samples));
        }
    }

    #[test]
    fn 预读限幅让小信号原样放大() {
        let mut limiter = Limiter::new(LimiterMode::Lookahead, 2, RATE, 2.0);
        let input = sine(440.0, 0.1, 4800);
        let mut output = input.clone();
        limiter.process(&mut output);
        let delay = (limiter.lookahead - 1) * 2;
        for (o, i) in output[delay..].iter().zip(&input) {
            assert!((o - i * 2.0).abs() < 1e-6);
        }
    }

    #[test]
    fn 改增益时平滑过渡() {
        let mut limiter = Limiter::new(LimiterMode::None, 1, RATE, 1.0);
        limiter.set_gain(3.0);
        let mut samples = vec![1.0; RATE as usize / 10];
        limiter.process(&mut samples);
        // 第一帧几乎没变，之后单调上升，100 ms 后到达目标。
        assert!(samples[0] < 1.01);
        assert!(samples.windows(2).all(|w| w[1] >= w[0]));
        assert!((samples[samples.len() - 1] - 3.0).abs() < 1e-3);
    }

    #[test]
    fn 软削波有界且单调() {
        let mut last = 0.0;
        for i in 0..1000 {
            let v = soft_clip(i as f32 / 100.0);
            assert!(v <= CEILING && v >= last);
            last = v;
        }
        assert_eq!(soft_clip(0.5), 0.5);
    }
}
