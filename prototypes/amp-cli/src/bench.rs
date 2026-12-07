//! 离线比较限幅方式：不经过声卡，直接在内存里处理合成信号。

use std::f32::consts::TAU;

use crate::db;
use crate::limiter::{Limiter, Mode};

const RATE: u32 = 48_000;

pub fn run() {
    let signals: [(&str, Vec<f32>, bool); 3] = [
        ("正弦 1 kHz -20 dBFS", sine(0.1), true),
        ("正弦 1 kHz -6 dBFS", sine(0.5), true),
        ("鼓点（静音后突然满幅）", drums(), false),
    ];
    println!(
        "{:<24}{:>6}{:>12}{:>10}{:>10}{:>10}",
        "信号", "增幅", "限幅", "输出峰", "超限", "THD"
    );
    for (name, input, steady) in &signals {
        for boost in [100.0, 200.0, 300.0] {
            for mode in [Mode::Lookahead, Mode::Soft, Mode::None] {
                let mut limiter = Limiter::new(mode, 2, RATE, 1.0 + boost / 100.0, 2.0, 50.0);
                let mut output = input.clone();
                limiter.process(&mut output);
                let stats = limiter.take_stats();
                // 不限幅时超过 1.0 的部分实际会被引擎硬削波，按削波后的波形算失真。
                output.iter_mut().for_each(|s| *s = s.clamp(-1.0, 1.0));
                let thd = if *steady {
                    format!("{:.2}%", thd(&output) * 100.0)
                } else {
                    "-".into()
                };
                println!(
                    "{name:<24}{:>6}{:>12}{:>10}{:>10}{:>10}",
                    format!("+{boost}%"),
                    format!("{mode:?}"),
                    db(stats.output_peak),
                    stats.over,
                    thd
                );
            }
        }
    }
}

/// 2 秒立体声 1 kHz 正弦。
fn sine(amplitude: f32) -> Vec<f32> {
    (0..RATE as usize * 2)
        .flat_map(|i| {
            let v = amplitude * (TAU * 1000.0 * i as f32 / RATE as f32).sin();
            [v, v]
        })
        .collect()
}

/// 每 0.5 秒一下：起音瞬间满幅、指数衰减的 80 Hz 低音加噪声，前面是静音。
fn drums() -> Vec<f32> {
    let mut seed = 1u32;
    (0..RATE as usize * 2)
        .flat_map(|i| {
            let t = (i % (RATE as usize / 2)) as f32 / RATE as f32;
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let noise = (seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0;
            let env = (-t * 20.0).exp();
            let v = (0.8 * (TAU * 80.0 * t).cos() + 0.2 * noise) * env;
            [v, v]
        })
        .collect()
}

/// 用最后 1 秒左声道算 2–10 次谐波相对基波的总谐波失真。
fn thd(stereo: &[f32]) -> f32 {
    let mono: Vec<f32> = stereo.as_chunks::<2>().0.iter().map(|f| f[0]).collect();
    let tail = &mono[mono.len() - RATE as usize..];
    let fundamental = goertzel(tail, 1000.0);
    let harmonics: f32 = (2..=10)
        .map(|k| goertzel(tail, 1000.0 * k as f32).powi(2))
        .sum();
    harmonics.sqrt() / fundamental
}

/// 单频点幅度。窗口正好 1 秒，整数频率没有频谱泄漏。
fn goertzel(samples: &[f32], freq: f32) -> f32 {
    let w = TAU * freq / RATE as f32;
    let coeff = 2.0 * w.cos();
    let (mut s1, mut s2) = (0.0f64, 0.0f64);
    for &x in samples {
        let s = f64::from(x) + f64::from(coeff) * s1 - s2;
        s2 = s1;
        s1 = s;
    }
    let power = s1 * s1 + s2 * s2 - f64::from(coeff) * s1 * s2;
    (power.max(0.0).sqrt() * 2.0 / samples.len() as f64) as f32
}
