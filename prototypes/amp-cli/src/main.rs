//! 增幅器原型（只做验证，不接入主程序）。
//!
//! 方案 A：用 Win11 的进程回环录下指定进程的声音，乘以增益、限幅后播放到默认设备。

mod bench;
mod limiter;
mod metrics;
mod wasapi;

use std::time::{Duration, Instant};

use limiter::{Limiter, Mode};
use wasapi::{Capture, Format, Render, SessionState};
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

const HELP: &str = "\
用法：
  amp-cli tone [--freq 440] [--level -50] [--secs 10] [--clicks]
      播放测试音（dBFS 电平）。--clicks 改为每 500 ms 一个 5 ms 的短音，用于测延迟。
  amp-cli probe <pid>
      问题 1：依次在“原样、静音、音量 0、音量 50%”下录 1 秒目标进程的声音，打印电平，最后恢复原状态。
  amp-cli amp <pid> <增幅%> [--limiter lookahead|soft|none] [--lookahead 2] [--release 50]
              [--prefill 10] [--buffer 40] [--mute-source | --duck 3] [--low-latency] [--measure] [--secs 10]
      录下目标进程的声音，乘以 (1 + 增幅%/100)，限幅后播放到默认设备。
      --mute-source  运行期间把目标进程的会话静音（结束时恢复）
      --duck <百分比>  运行期间把目标进程的会话音量压到该值（如 3），增益里乘回，原声几乎听不到（结束时恢复）
      --low-latency  播放流用 IAudioClient3 的最小引擎周期（会临时改小整个设备的周期）
      --measure      同时录本程序自己的输出，用两路短音的时间差测实际增加的延迟（配合 tone --clicks）
  amp-cli bench
      问题 3：离线（不出声）比较三种限幅方式在不同增幅下的峰值、超限采样数和失真。";

fn main() {
    if let Err(e) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
        eprintln!("初始化 COM 失败：{e}");
        return;
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("tone") => tone(&Args(&args[1..])),
        Some("probe") => probe(&Args(&args[1..])),
        Some("amp") => amp(&Args(&args[1..])),
        Some("bench") => {
            bench::run();
            Ok(())
        }
        _ => {
            println!("{HELP}");
            Ok(())
        }
    };
    if let Err(e) = result {
        eprintln!("错误：{e}");
        std::process::exit(1);
    }
}

type AnyResult<T> = Result<T, Box<dyn std::error::Error>>;

/// 极简参数解析：位置参数 + `--name value` / `--flag`。
struct Args<'a>(&'a [String]);

impl Args<'_> {
    fn positional(&self, index: usize) -> AnyResult<&str> {
        let mut seen = 0;
        let mut i = 0;
        while i < self.0.len() {
            let a = &self.0[i];
            if a.starts_with("--") {
                i += if self.is_flag(a) { 1 } else { 2 };
                continue;
            }
            if seen == index {
                return Ok(a);
            }
            seen += 1;
            i += 1;
        }
        Err(format!("缺少第 {} 个参数，运行 amp-cli 查看用法", index + 1).into())
    }

    fn is_flag(&self, name: &str) -> bool {
        matches!(
            name,
            "--clicks" | "--mute-source" | "--measure" | "--low-latency"
        )
    }

    fn flag(&self, name: &str) -> bool {
        self.0.iter().any(|a| a == name)
    }

    fn value<T: std::str::FromStr>(&self, name: &str, default: T) -> AnyResult<T> {
        match self.0.iter().position(|a| a == name) {
            None => Ok(default),
            Some(i) => self
                .0
                .get(i + 1)
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| format!("{name} 的值无效").into()),
        }
    }
}

fn db(linear: f32) -> String {
    if linear <= 1e-7 {
        "-inf".into()
    } else {
        format!("{:.1}", 20.0 * linear.log10())
    }
}

/// 当前时刻，QPC 换算成 100 纳秒（与录音包的时间戳同一时间轴）。
fn now_hns() -> u64 {
    let (mut count, mut freq) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut count);
        let _ = QueryPerformanceFrequency(&mut freq);
    }
    (count as i128 * 10_000_000 / freq.max(1) as i128) as u64
}

// ---------------------------------------------------------------- tone

fn tone(args: &Args) -> AnyResult<()> {
    let freq: f32 = args.value("--freq", 440.0)?;
    let level: f32 = args.value("--level", -50.0)?;
    let secs: f32 = args.value("--secs", 10.0)?;
    let clicks = args.flag("--clicks");
    let amplitude = 10f32.powf(level / 20.0);

    let format = Format::of_default_device()?;
    let render = Render::open(format, 100)?;
    let channels = format.channels();
    let rate = format.rate as usize;
    println!(
        "PID {}：播放{} {} Hz，{level} dBFS，{secs} 秒（{} Hz / {} 声道）",
        std::process::id(),
        if clicks { "短音" } else { "正弦" },
        if clicks { 1000.0 } else { freq },
        format.rate,
        channels
    );

    let total = (secs * rate as f32) as usize;
    let period = rate / 2;
    let burst = rate * 5 / 1000;
    let mut written = 0usize;
    let mut chunk = Vec::new();
    render.start()?;
    unmute_self()?;
    while written < total {
        chunk.clear();
        for i in written..(written + rate / 100).min(total) {
            let t = i as f32 / rate as f32;
            let v = if clicks {
                // 从余弦波峰开始，第一个采样就是满幅，起点清楚，便于对齐。
                if i % period < burst {
                    amplitude
                        * (std::f32::consts::TAU * 1000.0 * (i % period) as f32 / rate as f32).cos()
                } else {
                    0.0
                }
            } else {
                amplitude * (std::f32::consts::TAU * freq * t).sin()
            };
            chunk.extend(std::iter::repeat_n(v, channels));
        }
        let mut offset = 0;
        while offset < chunk.len() {
            let frames = render.write(&chunk[offset..])?;
            offset += frames * channels;
            if frames == 0 {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        written += chunk.len() / channels;
    }
    // 等缓冲区放完。
    while render.queued()? > 0 {
        std::thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

// ---------------------------------------------------------------- probe

fn probe(args: &Args) -> AnyResult<()> {
    let pid: u32 = args.positional(0)?.parse()?;
    let sessions = wasapi::sessions_of(pid)?;
    if sessions.is_empty() {
        return Err(format!("PID {pid} 在默认输出设备上没有音频会话").into());
    }
    let original: Vec<SessionState> = sessions
        .iter()
        .map(wasapi::get_state)
        .collect::<Result<_, _>>()?;
    println!(
        "PID {pid} 有 {} 个会话，原状态 {original:?}",
        sessions.len()
    );

    let format = Format::of_default_device()?;
    let capture = Capture::process_loopback(pid, format)?;
    capture.start()?;

    let cases: [(&str, Option<SessionState>); 4] = [
        ("原样", None),
        (
            "会话静音",
            Some(SessionState {
                volume: original[0].volume,
                mute: true,
            }),
        ),
        (
            "会话音量 0",
            Some(SessionState {
                volume: 0.0,
                mute: false,
            }),
        ),
        (
            "会话音量 50%",
            Some(SessionState {
                volume: 0.5,
                mute: false,
            }),
        ),
    ];
    let result = (|| -> AnyResult<()> {
        println!("{:<14}{:>12}{:>12}", "状态", "RMS dBFS", "峰值 dBFS");
        for (name, state) in cases {
            for (s, orig) in sessions.iter().zip(&original) {
                wasapi::set_state(s, state.unwrap_or(*orig))?;
            }
            // 等设置生效、旧数据排空。
            record(&capture, Duration::from_millis(300))?;
            let (rms, peak) = record(&capture, Duration::from_secs(1))?;
            println!("{name:<14}{:>12}{:>12}", db(rms), db(peak));
        }
        Ok(())
    })();
    for (s, orig) in sessions.iter().zip(&original) {
        wasapi::set_state(s, *orig)?;
    }
    println!("已恢复原状态");
    result
}

/// 录一段时间，返回 (RMS, 峰值)。
fn record(capture: &Capture, duration: Duration) -> AnyResult<(f32, f32)> {
    let deadline = Instant::now() + duration;
    let (mut sum, mut count, mut peak) = (0f64, 0u64, 0f32);
    while Instant::now() < deadline {
        capture.wait(50);
        while let Some(packet) = capture.read()? {
            for &s in &packet.samples {
                sum += f64::from(s) * f64::from(s);
                peak = peak.max(s.abs());
            }
            count += packet.samples.len() as u64;
        }
    }
    let rms = if count == 0 {
        0.0
    } else {
        (sum / count as f64).sqrt() as f32
    };
    Ok((rms, peak))
}

// ---------------------------------------------------------------- amp

fn amp(args: &Args) -> AnyResult<()> {
    let pid: u32 = args.positional(0)?.parse()?;
    let boost: f32 = args.positional(1)?.trim_start_matches('+').parse()?;
    let mode = match args.value("--limiter", "lookahead".to_string())?.as_str() {
        "lookahead" => Mode::Lookahead,
        "soft" => Mode::Soft,
        "none" => Mode::None,
        other => return Err(format!("未知限幅方式 {other}").into()),
    };
    let lookahead_ms: f32 = args.value("--lookahead", 2.0)?;
    let release_ms: f32 = args.value("--release", 50.0)?;
    let prefill_ms: u32 = args.value("--prefill", 10)?;
    let buffer_ms: u32 = args.value("--buffer", 40)?;
    let secs: u64 = args.value("--secs", 10)?;
    let measure = args.flag("--measure");
    if pid == std::process::id() {
        return Err("不能放大自己".into());
    }
    let duck: Option<f32> = match args.0.iter().any(|a| a == "--duck") {
        true => Some(args.value("--duck", 3.0f32)? / 100.0),
        false => None,
    };

    // 压低原声：进程回环录的是乘过会话音量之后的声音，所以不能静音，
    // 改为把会话音量压到 duck，再在增益里乘回 原音量 / duck（参考 FootstepBoost）。
    let source_guard = if args.flag("--mute-source") {
        Some(SessionGuard::new(pid, |s| SessionState {
            mute: true,
            ..s
        })?)
    } else if let Some(duck) = duck {
        Some(SessionGuard::new(pid, |s| SessionState {
            volume: duck,
            ..s
        })?)
    } else {
        None
    };
    let makeup = match (duck, &source_guard) {
        (Some(duck), Some(guard)) => guard.original_volume() / duck,
        _ => 1.0,
    };
    let gain = (1.0 + boost / 100.0) * makeup;
    if let Some(duck) = duck {
        println!(
            "压低原声：会话音量 {:.0}% → {:.1}%，补偿 ×{makeup:.1}（{} dB），残留原声比输出低 {} dB",
            source_guard.as_ref().map_or(0.0, |g| g.original_volume()) * 100.0,
            duck * 100.0,
            db(makeup),
            db(gain)
        );
    }

    let format = Format::of_default_device()?;
    let channels = format.channels();
    let rate = format.rate;
    let mut limiter = Limiter::new(mode, channels, rate, gain, lookahead_ms, release_ms);

    let cpu_idle_start = metrics::cpu_seconds();
    let capture = Capture::process_loopback(pid, format)?;
    let render = if args.flag("--low-latency") {
        let (render, min, default) = Render::open_low_latency(format)?;
        println!(
            "低延迟播放：引擎周期 {min} 帧（{:.2} ms，默认 {default} 帧），缓冲区 {} 帧",
            f64::from(min) * 1000.0 / f64::from(rate),
            render.buffer_frames()
        );
        render
    } else {
        Render::open(format, buffer_ms)?
    };
    let self_capture = if measure {
        Some(Capture::process_loopback(std::process::id(), format)?)
    } else {
        None
    };

    let silence = vec![0.0f32; (rate * prefill_ms / 1000) as usize * channels];
    render.write(&silence)?;
    render.start()?;
    unmute_self()?;
    capture.start()?;
    if let Some(c) = &self_capture {
        c.start()?;
    }

    println!(
        "放大 PID {pid}：+{boost}%（×{gain:.2}），限幅 {mode:?}，限幅延迟 {:.1} ms，预填 {prefill_ms} ms，缓冲 {buffer_ms} ms，{secs} 秒",
        limiter.latency_frames() as f64 * 1000.0 / f64::from(rate)
    );
    println!(
        "{:>4} {:>8} {:>8} {:>7} {:>6} {:>8} {:>8} {:>8} {:>6} {:>6} {:>7}",
        "秒",
        "输入峰",
        "输出峰",
        "最大压缩",
        "超限",
        "录音迟",
        "播放队列",
        "估计延迟",
        "丢帧",
        "断续",
        "CPU%"
    );

    let mut source_onsets = Onsets::default();
    let mut self_onsets = Onsets::default();
    // 原声短音起点所在的包写进播放缓冲区的时刻，用来把延迟拆成录音段和播放段。
    let mut write_times = Vec::new();
    let mut window = Window::default();
    let mut totals = Window::default();
    let start = Instant::now();
    let mut next_report = start + Duration::from_secs(1);
    let mut cpu_last = metrics::cpu_seconds();
    let mut cpu_samples = Vec::new();
    let mut second = 0;

    // 播放缓冲区放不下的部分先排队，下次再写；超过 200 ms 丢掉最旧的。
    let mut pending: Vec<f32> = Vec::new();
    let pending_max = rate as usize / 5 * channels;
    let mut packet_frames = (usize::MAX, 0usize);

    while start.elapsed() < Duration::from_secs(secs) {
        capture.wait(if pending.is_empty() { 100 } else { 1 });
        let written = render.write(&pending)?;
        pending.drain(..written * channels);
        while let Some(mut packet) = capture.read()? {
            let arrival_ms = now_hns().saturating_sub(packet.qpc) as f64 / 10_000.0;
            let frames = packet.samples.len() / channels;
            packet_frames = (packet_frames.0.min(frames), packet_frames.1.max(frames));
            let onsets_before = source_onsets.times.len();
            if measure {
                source_onsets.feed(&packet.samples, makeup, packet.qpc, rate, channels);
            }
            limiter.process(&mut packet.samples);
            let queued = render.queued()?;
            pending.extend_from_slice(&packet.samples);
            let written = render.write(&pending)?;
            pending.drain(..written * channels);
            if source_onsets.times.len() > onsets_before {
                write_times.push(now_hns());
            }
            if pending.len() > pending_max {
                let excess = pending.len() - pending_max;
                pending.drain(..excess);
                window.dropped += (excess / channels) as u64;
            }
            window.discontinuities += u64::from(packet.discontinuity);
            window.add_latency(arrival_ms, f64::from(queued) * 1000.0 / f64::from(rate));
        }
        if let Some(c) = &self_capture {
            while let Some(packet) = c.read()? {
                self_onsets.feed(&packet.samples, 1.0, packet.qpc, rate, channels);
            }
        }

        if Instant::now() >= next_report {
            next_report += Duration::from_secs(1);
            second += 1;
            let cpu_now = metrics::cpu_seconds();
            let cpu = (cpu_now - cpu_last) * 100.0;
            cpu_last = cpu_now;
            cpu_samples.push(cpu);
            let stats = limiter.take_stats();
            let lookahead_ms = limiter.latency_frames() as f64 * 1000.0 / f64::from(rate);
            println!(
                "{second:>4} {:>8} {:>8} {:>7} {:>6} {:>8.1} {:>8.1} {:>8.1} {:>6} {:>6} {:>7.2}",
                db(stats.input_peak),
                db(stats.output_peak),
                format!("{} dB", db(stats.min_gain_ratio)),
                stats.over,
                window.arrival_avg(),
                window.queue_avg(),
                window.arrival_avg() + window.queue_avg() + lookahead_ms,
                window.dropped,
                window.discontinuities,
                cpu
            );
            totals.merge(&window);
            window = Window::default();
        }
    }
    totals.merge(&window);
    drop(source_guard);

    let lookahead_ms = limiter.latency_frames() as f64 * 1000.0 / f64::from(rate);
    println!("—— 汇总 ——");
    println!(
        "估计增加的延迟：录音迟 {:.1}（最大 {:.1}）+ 播放队列 {:.1}（最大 {:.1}）+ 限幅 {lookahead_ms:.1} ≈ {:.1} ms",
        totals.arrival_avg(),
        totals.arrival_max,
        totals.queue_avg(),
        totals.queue_max,
        totals.arrival_avg() + totals.queue_avg() + lookahead_ms
    );
    println!(
        "丢帧 {}，录音断续 {} 次，录音包 {}–{} 帧",
        totals.dropped, totals.discontinuities, packet_frames.0, packet_frames.1
    );
    if !cpu_samples.is_empty() {
        let avg = cpu_samples.iter().sum::<f64>() / cpu_samples.len() as f64;
        let max = cpu_samples.iter().cloned().fold(0.0, f64::max);
        println!(
            "CPU（占单核百分比）：平均 {avg:.2}%，最高 {max:.2}%；工作集 {:.1} MB；启动到结束累计 CPU {:.3} 秒",
            metrics::working_set_mb(),
            metrics::cpu_seconds() - cpu_idle_start
        );
    }
    if measure {
        let delays = self_onsets.delays_after(&source_onsets.times);
        if delays.is_empty() {
            println!(
                "实测延迟：没有配对成功（原声 {} 个短音，输出 {} 个）。确认目标在播 tone --clicks。",
                source_onsets.times.len(),
                self_onsets.times.len()
            );
        } else {
            println!(
                "实测增加的延迟（{} 个短音）：{}",
                delays.len(),
                spread(delays)
            );
            let captured: Vec<f64> = source_onsets
                .times
                .iter()
                .zip(&write_times)
                .map(|(&s, &w)| w.saturating_sub(s) as f64 / 10_000.0)
                .collect();
            let rendered = self_onsets.delays_after(&write_times);
            println!("  其中 原声混音 → 写进播放缓冲区：{}", spread(captured));
            println!(
                "  其中 写进播放缓冲区 → 本程序输出混音：{}",
                spread(rendered)
            );
        }
    }
    Ok(())
}

/// “最小 / 中位 / 最大”。
fn spread(mut values: Vec<f64>) -> String {
    if values.is_empty() {
        return "无数据".into();
    }
    values.sort_by(f64::total_cmp);
    format!(
        "最小 {:.1}，中位 {:.1}，最大 {:.1} ms",
        values[0],
        values[values.len() / 2],
        values[values.len() - 1]
    )
}

/// Windows 按程序路径记住会话的静音状态（`tone` 和 `amp` 是同一个 exe），
/// 在音量合成器里静音过一次，之后每次启动都是静音的，这里取消。
/// 只改本次运行的会话，不改 Windows 记住的状态。
fn unmute_self() -> AnyResult<()> {
    for s in wasapi::sessions_of(std::process::id())? {
        let state = wasapi::get_state(&s)?;
        if state.mute {
            wasapi::set_state(
                &s,
                SessionState {
                    mute: false,
                    ..state
                },
            )?;
            println!("本程序的播放会话被静音了（Windows 记住的状态），本次运行已取消静音");
        }
    }
    Ok(())
}

/// 临时改某个进程所有会话的状态，析构时恢复原状态。
struct SessionGuard {
    sessions: Vec<(
        windows::Win32::Media::Audio::ISimpleAudioVolume,
        SessionState,
    )>,
}

impl SessionGuard {
    fn new(pid: u32, change: impl Fn(SessionState) -> SessionState) -> AnyResult<Self> {
        let mut sessions = Vec::new();
        for s in wasapi::sessions_of(pid)? {
            let state = wasapi::get_state(&s)?;
            wasapi::set_state(&s, change(state))?;
            sessions.push((s, state));
        }
        if sessions.is_empty() {
            return Err(format!("PID {pid} 在默认输出设备上没有音频会话").into());
        }
        Ok(Self { sessions })
    }

    /// 改之前第一个会话的音量。
    fn original_volume(&self) -> f32 {
        self.sessions[0].1.volume
    }
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        for (s, state) in &self.sessions {
            let _ = wasapi::set_state(s, *state);
        }
    }
}

/// 一段时间内的延迟与故障计数。
#[derive(Default)]
struct Window {
    arrival_sum: f64,
    arrival_max: f64,
    queue_sum: f64,
    queue_max: f64,
    packets: u64,
    dropped: u64,
    discontinuities: u64,
}

impl Window {
    fn add_latency(&mut self, arrival: f64, queue: f64) {
        self.arrival_sum += arrival;
        self.arrival_max = self.arrival_max.max(arrival);
        self.queue_sum += queue;
        self.queue_max = self.queue_max.max(queue);
        self.packets += 1;
    }

    fn arrival_avg(&self) -> f64 {
        self.arrival_sum / self.packets.max(1) as f64
    }

    fn queue_avg(&self) -> f64 {
        self.queue_sum / self.packets.max(1) as f64
    }

    fn merge(&mut self, other: &Self) {
        self.arrival_sum += other.arrival_sum;
        self.arrival_max = self.arrival_max.max(other.arrival_max);
        self.queue_sum += other.queue_sum;
        self.queue_max = self.queue_max.max(other.queue_max);
        self.packets += other.packets;
        self.dropped += other.dropped;
        self.discontinuities += other.discontinuities;
    }
}

/// 检测短音起点：静音至少 100 ms 后第一个超过阈值的帧。
#[derive(Default)]
struct Onsets {
    quiet_frames: u64,
    armed: bool,
    /// 起点时刻，100 纳秒。
    times: Vec<u64>,
}

impl Onsets {
    const THRESHOLD: f32 = 1e-4;

    /// `scale`：检测前先乘的倍数，压低原声时用补偿倍数把原声还原到正常电平。
    fn feed(&mut self, samples: &[f32], scale: f32, qpc: u64, rate: u32, channels: usize) {
        for (i, frame) in samples.chunks_exact(channels).enumerate() {
            let loud = frame.iter().any(|s| s.abs() * scale > Self::THRESHOLD);
            if loud {
                if self.armed {
                    self.times
                        .push(qpc + i as u64 * 10_000_000 / u64::from(rate));
                    self.armed = false;
                }
                self.quiet_frames = 0;
            } else {
                self.quiet_frames += 1;
                if self.quiet_frames >= u64::from(rate) / 10 {
                    self.armed = true;
                }
            }
        }
    }

    /// 每个输出短音与它之前最近的原声短音的时间差（毫秒）。
    fn delays_after(&self, sources: &[u64]) -> Vec<f64> {
        self.times
            .iter()
            .filter_map(|&t| {
                let source = sources.iter().rev().find(|&&s| s <= t)?;
                let delay = (t - source) as f64 / 10_000.0;
                // 超过半个周期说明配错了。
                (delay < 250.0).then_some(delay)
            })
            .collect()
    }
}
