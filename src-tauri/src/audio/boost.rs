//! 增幅器和音量减小的规则：哪些应用要放大或减小、哪些进程能放大，以及崩溃恢复文件。不调用 Core Audio，便于单元测试。
//!
//! 进程回环录的是乘过会话音量之后的声音，静音后就录不到（原型 README）。所以放大时把会话音量压到
//! “用户设的音量 × 压低比例”，录下来再乘 增幅 / 压低比例：听到的 = 用户设的音量 × 增幅，原声只剩
//! 压低比例那么大（3% 约低 30 dB）。按比例压（不是压到固定值），调应用音量时增益不变，音量 0 时也没有残留。
//!
//! 音量减小只压低、不录音：会话音量 = 用户设的音量 × 减小比例。
//!
//! 后台静音（`background.rs`）也只压低：会话音量再乘后台系数（静音为 0），与上面两种相乘。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::FadeTime;
use super::app_info::SYSTEM_APP_ID;
use super::limiter::LimiterMode;
use crate::config::{AmpMode, BackgroundAction, Settings};

/// 应用要怎么处理：放大（倍数）或减小（比例，0–1）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Effect {
    Boost(f32),
    Reduce(f32),
}

impl Effect {
    /// 会话音量压到用户音量的多少：放大时为压低比例 `duck`，减小时为减小比例。
    pub fn ratio(self, duck: f32) -> f32 {
        match self {
            Self::Boost(_) => duck,
            Self::Reduce(ratio) => ratio,
        }
    }
}

/// 音频线程用到的增幅器和音量减小设置。
#[derive(Debug, Clone, PartialEq)]
pub struct AmpConfig {
    pub enabled: bool,
    /// 整体增幅模式的增幅倍数；单应用模式为 `None`。
    pub overall: Option<f32>,
    /// 单应用模式：应用 → 增幅倍数。
    pub apps: HashMap<String, f32>,
    pub limiter: LimiterMode,
    /// 压低比例（0–1）。
    pub duck: f32,
    /// 崩溃恢复文件，无法保存设置时为 `None`。
    pub recovery: Option<PathBuf>,
    /// 音量减小：开关、整体比例（单应用模式为 `None`）和单应用模式下应用 → 比例。
    pub reduce_enabled: bool,
    pub reduce_overall: Option<f32>,
    pub reduce_apps: HashMap<String, f32>,
    /// 后台静音：应用 → 切到后台时的系数（静音为 0）。没开后台静音时为空。
    pub background: HashMap<String, f32>,
    /// 切到后台、切回前台时的渐变时长，跟“音量渐变”设置走。
    pub fade: FadeTime,
}

impl Default for AmpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            overall: None,
            apps: HashMap::new(),
            limiter: LimiterMode::default(),
            duck: 0.03,
            recovery: None,
            reduce_enabled: false,
            reduce_overall: None,
            reduce_apps: HashMap::new(),
            background: HashMap::new(),
            fade: None,
        }
    }
}

impl AmpConfig {
    pub fn from_settings(settings: &Settings, recovery: Option<PathBuf>) -> Self {
        let multiplier = |percent: u32| percent as f32 / 100.0;
        Self {
            enabled: settings.amp_enabled,
            overall: (settings.amp_mode == AmpMode::Overall)
                .then(|| multiplier(settings.amp_overall_boost)),
            apps: settings
                .amp_apps
                .iter()
                .map(|a| (a.app_id.clone(), multiplier(a.boost)))
                .collect(),
            limiter: settings.amp_limiter,
            duck: settings.amp_duck_percent as f32 / 100.0,
            recovery,
            reduce_enabled: settings.reduce_enabled,
            reduce_overall: (settings.reduce_mode == AmpMode::Overall)
                .then(|| multiplier(settings.reduce_overall_percent)),
            reduce_apps: settings
                .reduce_apps
                .iter()
                .map(|a| (a.app_id.clone(), multiplier(a.percent)))
                .collect(),
            background: settings
                .background_apps
                .iter()
                .filter(|_| settings.background_mute)
                .map(|a| {
                    let factor = match a.action {
                        BackgroundAction::Mute => 0.0,
                        BackgroundAction::Lower => multiplier(settings.background_lower_percent),
                    };
                    (a.app_id.clone(), factor)
                })
                .collect(),
            fade: settings.fade_time(),
        }
    }

    /// 增幅器、音量减小或后台静音开着。
    pub fn any_enabled(&self) -> bool {
        self.enabled || self.reduce_enabled || !self.background.is_empty()
    }

    /// 应用要放大还是减小，都不用时为 `None`（增幅 1.0x、减小比例为 100% 也算不用）。
    /// 单应用名单优先于另一边的整体模式（2026-12-09 用户决定）。系统声音不放大：整体增幅也不含它
    /// （2026-12-08 用户决定），但能减小。
    pub fn effect_of(&self, app_id: &str) -> Option<Effect> {
        let boost_on = self.enabled && app_id != SYSTEM_APP_ID;
        // 1.0x 不压低、不录音：放大要靠压低原声，程序被强制结束时应用会停在压低后的音量（2026-12-10 用户决定）。
        let boost = |boost: f32| (boost > 1.0).then_some(Effect::Boost(boost));
        let reduce = |ratio: f32| (ratio < 1.0).then_some(Effect::Reduce(ratio));
        if boost_on
            && self.overall.is_none()
            && let Some(&multiplier) = self.apps.get(app_id)
        {
            return boost(multiplier);
        }
        if self.reduce_enabled
            && self.reduce_overall.is_none()
            && let Some(&ratio) = self.reduce_apps.get(app_id)
        {
            return reduce(ratio);
        }
        if boost_on && let Some(multiplier) = self.overall {
            return boost(multiplier);
        }
        self.reduce_overall
            .filter(|_| self.reduce_enabled)
            .and_then(reduce)
    }
}

/// 一个被压低的应用：用户设的音量和压低比例。写进恢复文件，程序被强制结束后下次启动时还原。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Ducked {
    pub volume: f32,
    pub ratio: f32,
}

impl Ducked {
    /// 压低后的会话音量。
    pub fn level(&self) -> f32 {
        self.volume * self.ratio
    }
}

/// 两个会话音量是否相同（Windows 存的是浮点，读回来可能有微小误差）。
pub fn same_volume(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.0005
}

/// 恢复文件中的一项。`restored`：已经还原过，只等别的设备上留着压低值的会话再出现（见 `Recovery`）。
#[derive(Serialize, Deserialize)]
struct RecoveryEntry {
    #[serde(flatten)]
    ducked: Ducked,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    restored: bool,
}

/// 恢复文件的内容。
#[derive(Debug, Default, PartialEq)]
pub struct Recovery {
    /// 压低中的应用（含已退出、等下次出现再还原的）。
    pub ducked: HashMap<String, Ducked>,
    /// 已还原的应用。Windows 按“应用 + 设备”分别记会话音量：压低时断开的设备（如蓝牙耳机）上，
    /// 这个应用还是压低后的音量，设备再连上时，音量正好是压低值的会话还原成用户音量。
    pub restored: HashMap<String, Ducked>,
}

pub fn load_recovery(path: &Path) -> Recovery {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Recovery::default();
    };
    match serde_json::from_str::<HashMap<String, RecoveryEntry>>(&text) {
        Ok(entries) => {
            let mut recovery = Recovery::default();
            for (app_id, entry) in entries {
                let map = if entry.restored {
                    &mut recovery.restored
                } else {
                    &mut recovery.ducked
                };
                map.insert(app_id, entry.ducked);
            }
            recovery
        }
        Err(e) => {
            eprintln!("[amp] 恢复文件无法解析，忽略：{e}");
            Recovery::default()
        }
    }
}

/// 参数同 `Recovery` 的两项，都为空时删掉文件。
pub fn save_recovery(
    path: &Path,
    ducked: &HashMap<String, Ducked>,
    restored: &HashMap<String, Ducked>,
) {
    let entries: HashMap<&str, RecoveryEntry> = restored
        .iter()
        .map(|(app_id, &ducked)| (app_id, true, ducked))
        .chain(
            ducked
                .iter()
                .map(|(app_id, &ducked)| (app_id, false, ducked)),
        )
        .map(|(app_id, restored, ducked)| (app_id.as_str(), RecoveryEntry { ducked, restored }))
        .collect();
    let result = if entries.is_empty() {
        match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    } else {
        serde_json::to_vec_pretty(&entries)
            .map_err(std::io::Error::other)
            .and_then(|json| crate::config::write_atomic(path, &json))
    };
    if let Err(e) = result {
        eprintln!("[amp] 无法写入恢复文件：{e}");
    }
}

/// `pid` 的各级父进程（不含自己）。父进程退出后 PID 可能被复用而形成环，最多找 64 级。
fn ancestors(pid: u32, parents: &HashMap<u32, u32>) -> Vec<u32> {
    let mut found = Vec::new();
    let mut current = pid;
    while let Some(&parent) = parents.get(&current) {
        if parent == 0 || parent == pid || found.contains(&parent) || found.len() >= 64 {
            break;
        }
        found.push(parent);
        current = parent;
    }
    found
}

/// 不能放大的会话进程。进程回环录的是整个进程树，所以这些进程不能录：
/// - 本程序在它的进程树里（如资源管理器）：会把放大后的声音再录进去，越放越大；
/// - 它的进程树里有别的应用的会话进程（如启动器和它打开的游戏）：别的应用会被多播一遍。
///
/// `sessions` 为会话进程 → 所属应用。
pub fn blocked_pids(
    sessions: &HashMap<u32, String>,
    parents: &HashMap<u32, u32>,
    own: u32,
) -> HashSet<u32> {
    let mut blocked: HashSet<u32> = ancestors(own, parents)
        .into_iter()
        .filter(|pid| sessions.contains_key(pid))
        .collect();
    for (&pid, app_id) in sessions {
        for ancestor in ancestors(pid, parents) {
            if sessions.get(&ancestor).is_some_and(|a| a != app_id) {
                blocked.insert(ancestor);
            }
        }
    }
    blocked
}

/// 录 `pid` 的声音时实际要录的进程：同一应用里最上层的会话进程，录它的进程树就带上了 `pid`。
/// 这样同一应用的父子进程不会被录两遍。
pub fn capture_root(pid: u32, sessions: &HashMap<u32, String>, parents: &HashMap<u32, u32>) -> u32 {
    let Some(app_id) = sessions.get(&pid) else {
        return pid;
    };
    ancestors(pid, parents)
        .into_iter()
        .rev()
        .find(|a| sessions.get(a) == Some(app_id))
        .unwrap_or(pid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{AmpApp, BackgroundApp, ReduceApp};

    fn map(pairs: &[(u32, &str)]) -> HashMap<u32, String> {
        pairs.iter().map(|&(p, a)| (p, a.to_string())).collect()
    }

    #[test]
    fn 按设置决定放大哪些应用() {
        let mut settings = Settings {
            amp_enabled: true,
            amp_apps: vec![AmpApp {
                app_id: "music".into(),
                name: "Music".into(),
                boost: 250,
            }],
            ..Settings::default()
        };
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("music"), Some(Effect::Boost(2.5)));
        assert_eq!(config.effect_of("edge"), None);
        assert!((config.duck - 0.03).abs() < 1e-6);

        settings.amp_mode = AmpMode::Overall;
        settings.amp_overall_boost = 300;
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("edge"), Some(Effect::Boost(3.0)));
        assert_eq!(config.effect_of(SYSTEM_APP_ID), None);

        settings.amp_enabled = false;
        assert_eq!(
            AmpConfig::from_settings(&settings, None).effect_of("edge"),
            None
        );
    }

    #[test]
    fn 增幅1倍不放大() {
        let mut settings = Settings {
            amp_enabled: true,
            amp_apps: vec![AmpApp {
                app_id: "music".into(),
                name: "Music".into(),
                boost: 100,
            }],
            reduce_enabled: true,
            reduce_mode: AmpMode::Overall,
            reduce_overall_percent: 40,
            ..Settings::default()
        };
        // 名单里 1.0x 的不放大，也不落到另一边的整体减小。
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("music"), None);
        assert_eq!(config.effect_of("chat"), Some(Effect::Reduce(0.4)));

        settings.reduce_enabled = false;
        settings.amp_mode = AmpMode::Overall;
        settings.amp_overall_boost = 100;
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("edge"), None);
    }

    #[test]
    fn 音量减小和增幅器同时开时单应用名单优先() {
        let reduce = |id: &str, percent| ReduceApp {
            app_id: id.into(),
            name: id.into(),
            percent,
        };
        let mut settings = Settings {
            amp_enabled: true,
            amp_mode: AmpMode::Overall,
            amp_overall_boost: 300,
            amp_apps: vec![AmpApp {
                app_id: "music".into(),
                name: "Music".into(),
                boost: 250,
            }],
            reduce_enabled: true,
            reduce_apps: vec![
                reduce("chat", 50),
                reduce(SYSTEM_APP_ID, 20),
                reduce("full", 100),
            ],
            ..Settings::default()
        };
        // 整体增幅 + 单应用减小：名单里的减小，100% 的不放大也不减小，其他放大，系统声音可以减小。
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("chat"), Some(Effect::Reduce(0.5)));
        assert_eq!(config.effect_of("full"), None);
        assert_eq!(config.effect_of("music"), Some(Effect::Boost(3.0)));
        assert_eq!(config.effect_of(SYSTEM_APP_ID), Some(Effect::Reduce(0.2)));

        // 单应用增幅 + 整体减小：增幅名单里的放大，其他（含系统声音）减小。
        settings.amp_mode = AmpMode::Apps;
        settings.reduce_mode = AmpMode::Overall;
        settings.reduce_overall_percent = 40;
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("music"), Some(Effect::Boost(2.5)));
        assert_eq!(config.effect_of("chat"), Some(Effect::Reduce(0.4)));
        assert_eq!(config.effect_of(SYSTEM_APP_ID), Some(Effect::Reduce(0.4)));

        // 整体减小 100% 等于不减小；关掉音量减小后都不减小。
        settings.reduce_overall_percent = 100;
        assert_eq!(
            AmpConfig::from_settings(&settings, None).effect_of("chat"),
            None
        );
        settings.reduce_overall_percent = 40;
        settings.reduce_enabled = false;
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(config.effect_of("chat"), None);
        assert_eq!(config.effect_of("music"), Some(Effect::Boost(2.5)));
        assert!(config.any_enabled());
    }

    #[test]
    fn 后台静音按设置给出各应用的系数() {
        let app = |id: &str, action| BackgroundApp {
            app_id: id.into(),
            name: id.into(),
            action,
        };
        let mut settings = Settings {
            background_mute: true,
            background_apps: vec![
                app("game", BackgroundAction::Mute),
                app("video", BackgroundAction::Lower),
            ],
            background_lower_percent: 70,
            ..Settings::default()
        };
        let config = AmpConfig::from_settings(&settings, None);
        assert_eq!(
            config.background,
            HashMap::from([("game".into(), 0.0), ("video".into(), 0.7)])
        );
        assert!(config.any_enabled());

        settings.background_mute = false;
        let config = AmpConfig::from_settings(&settings, None);
        assert!(config.background.is_empty());
        assert!(!config.any_enabled());
    }

    #[test]
    fn 本程序的上级进程和含其他应用的进程树不能放大() {
        // 1 资源管理器 → 2 本程序；1 → 3 启动器 → 4 游戏；5 浏览器 → 6 浏览器音频进程。
        let parents = HashMap::from([(2, 1), (3, 1), (4, 3), (6, 5), (1, 0)]);
        let sessions = map(&[
            (1, "explorer"),
            (3, "launcher"),
            (4, "game"),
            (5, "browser"),
            (6, "browser"),
        ]);
        let blocked = blocked_pids(&sessions, &parents, 2);
        assert_eq!(blocked, HashSet::from([1, 3]));
    }

    #[test]
    fn 同一应用的子进程从最上层的会话进程录() {
        let parents = HashMap::from([(6, 5), (7, 6), (5, 1)]);
        let sessions = map(&[(5, "browser"), (7, "browser"), (1, "explorer")]);
        assert_eq!(capture_root(7, &sessions, &parents), 5);
        assert_eq!(capture_root(5, &sessions, &parents), 5);
    }

    #[test]
    fn 父进程表有环时不会死循环() {
        let parents = HashMap::from([(1, 2), (2, 3), (3, 1)]);
        assert_eq!(ancestors(1, &parents), vec![2, 3]);
    }

    #[test]
    fn 恢复文件读写() {
        let dir = std::env::temp_dir().join(format!("amp-recovery-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("amp-restore.json");
        let entry = Ducked {
            volume: 0.5,
            ratio: 0.03,
        };
        let recovery = Recovery {
            ducked: HashMap::from([("music".to_string(), entry)]),
            restored: HashMap::from([("chat".to_string(), entry)]),
        };
        save_recovery(&path, &recovery.ducked, &recovery.restored);
        assert_eq!(load_recovery(&path), recovery);
        // 旧版本写的文件没有 `restored`，都算压低中。
        std::fs::write(&path, r#"{"music":{"volume":0.5,"ratio":0.03}}"#).unwrap();
        assert_eq!(load_recovery(&path).ducked["music"], entry);
        save_recovery(&path, &HashMap::new(), &HashMap::new());
        assert!(!path.exists());
        assert_eq!(load_recovery(&path), Recovery::default());
        let _ = std::fs::remove_dir_all(dir);
    }
}
