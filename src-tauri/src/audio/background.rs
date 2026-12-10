//! 后台静音：名单里的应用切到后台时，会话音量再乘一个后台系数（静音为 0，调低为设置的比例），
//! 切回前台时回到 1。系数的写入和增幅器、音量减小共用 `thread.rs` 的 `sync_amp`。
//!
//! 哪些应用算前台：前台窗口所属进程的应用，以及从前台进程启动、自己没有窗口的子进程（如用 WebView2
//! 的应用在子进程里出声）。从前台进程启动、有自己窗口的子进程（如从资源管理器、启动器打开的程序）
//! 是另一个应用，不算。本程序的窗口在前台时不改（见 `crate::foreground`）。

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use super::fade::Fade;

/// 一个应用的后台系数，变化时按“音量渐变”的时长渐变。
pub struct Factor {
    target: f32,
    fade: Option<Fade>,
}

impl Factor {
    /// 一开始就是 `target`，不渐变（应用刚出现、刚加入名单）。
    pub fn new(target: f32) -> Self {
        Self { target, fade: None }
    }

    pub fn target(&self) -> f32 {
        self.target
    }

    /// 此刻的系数。渐变到头后正好是目标值（渐变公式算出来可能差一点，1 差一点就不算还原）。
    pub fn value(&self, now: Instant) -> f32 {
        match &self.fade {
            Some(f) if !f.is_done(now) => f.value(now),
            _ => self.target,
        }
    }

    /// 改目标值，`duration` 为 `None` 时直接跳过去。渐变途中从当前位置转向。
    pub fn set(&mut self, target: f32, duration: Option<Duration>, now: Instant) {
        if target == self.target {
            return;
        }
        let from = self.value(now);
        self.fade = duration.map(|d| Fade::new(from, target, d, now));
        self.target = target;
    }

    pub fn is_fading(&self) -> bool {
        self.fade.is_some()
    }

    /// 渐变到头的停下。
    pub fn finish_if_done(&mut self, now: Instant) {
        if self.fade.as_ref().is_some_and(|f| f.is_done(now)) {
            self.fade = None;
        }
    }
}

/// 算作前台的进程：前台进程本身，加上它启动的、路上都没有自己窗口（`windowed`）的子孙进程。
/// `parents` 为进程 → 父进程。
pub fn foreground_family(
    foreground: u32,
    parents: &HashMap<u32, u32>,
    windowed: &HashSet<u32>,
) -> HashSet<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&pid, &parent) in parents {
        // PID 复用可能让进程看起来是自己的父进程。
        if pid != parent {
            children.entry(parent).or_default().push(pid);
        }
    }
    let mut family = HashSet::from([foreground]);
    let mut stack = vec![foreground];
    while let Some(pid) = stack.pop() {
        for &child in children.get(&pid).into_iter().flatten() {
            if !windowed.contains(&child) && family.insert(child) {
                stack.push(child);
            }
        }
    }
    family
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: Duration = Duration::from_millis(200);

    #[test]
    fn 系数渐变到头后停在目标值() {
        let now = Instant::now();
        let mut factor = Factor::new(1.0);
        factor.set(0.0, Some(D), now);
        assert!(factor.is_fading());
        assert!((factor.value(now + D / 2) - 0.5).abs() < 1e-6);
        factor.set(1.0, Some(D), now + D / 2);
        assert!(
            (factor.value(now + D / 2) - 0.5).abs() < 1e-6,
            "从当前位置转向"
        );
        factor.finish_if_done(now + D * 2);
        assert!(!factor.is_fading());
        assert_eq!(factor.value(now + D * 2), 1.0);
    }

    #[test]
    fn 不渐变时直接跳到目标值() {
        let now = Instant::now();
        let mut factor = Factor::new(1.0);
        factor.set(0.7, None, now);
        assert!(!factor.is_fading());
        assert_eq!(factor.value(now), 0.7);
        assert_eq!(factor.target(), 0.7);
    }

    #[test]
    fn 前台进程带上没有窗口的子孙进程() {
        // 1 资源管理器 → 2 浏览器（有窗口）→ 3 浏览器音频进程；1 → 4 应用（有窗口）→ 5 WebView2 → 6 WebView2 音频。
        let parents = HashMap::from([(2, 1), (3, 2), (4, 1), (5, 4), (6, 5), (7, 7)]);
        let windowed = HashSet::from([1, 2, 4]);
        assert_eq!(
            foreground_family(4, &parents, &windowed),
            HashSet::from([4, 5, 6])
        );
        // 资源管理器在前台时，从它打开的、有自己窗口的程序不算。
        assert_eq!(
            foreground_family(1, &parents, &windowed),
            HashSet::from([1])
        );
        assert_eq!(
            foreground_family(7, &parents, &windowed),
            HashSet::from([7])
        );
    }
}
