//! 增幅器、音量减小和后台静音：压低会话音量、开关放大线程、跟踪前台应用，以及崩溃恢复文件。

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use super::{RECOVERY_SAVE_DELAY, State};
use crate::audio::amp::Engine;
use crate::audio::app_info;
use crate::audio::background::{self, Factor};
use crate::audio::boost::{self, AmpConfig, Ducked, Effect};
use crate::audio::fade;

impl State {
    /// 让会话音量和放大线程与增幅器、音量减小的设置一致：要放大的应用压低、开放大线程，要减小的
    /// 只压低，都不用的还原。`tree_changed`：会话有增减，要重新读父进程表。
    pub(super) fn sync_amp(&mut self, tree_changed: bool) {
        // 都没开、也没有要还原的应用时什么都不用做（平时音量变化都会走到这里）。
        if !self.amp.any_enabled()
            && self.ducked.is_empty()
            && self.engines.is_empty()
            && self.background.is_empty()
            && (self.restored.is_empty() || !tree_changed)
        {
            self.boost_failed.clear();
            return;
        }
        let now = Instant::now();
        if tree_changed && !self.amp.background.is_empty() {
            self.refresh_foreground();
        }
        self.update_background(now);
        let own = std::process::id();
        // 会话进程 → 所属应用（不含本程序和系统声音）。
        let session_pids: HashMap<u32, String> = self
            .sessions
            .values()
            .filter(|s| s.pid != 0 && s.pid != own)
            .map(|s| (s.pid, s.app.app_id.clone()))
            .collect();
        let unboostable = self.unboostable_apps(&session_pids, tree_changed, own);
        let (structural, changed) = self.write_ducked(&unboostable, now, tree_changed, own);
        self.sync_engines(&unboostable, &session_pids, own);
        if structural || changed {
            self.mark_recovery(structural);
        }
    }

    /// 不能放大的应用：进程树不能录（`blocked_pids`）或放大线程出错退出的。同时按需重读父进程表、
    /// 清理出错退出的放大线程，并记下其中要放大的应用，主窗口标出（`boost_failed`）。
    fn unboostable_apps(
        &mut self,
        session_pids: &HashMap<u32, String>,
        tree_changed: bool,
        own: u32,
    ) -> HashSet<String> {
        if !self.amp.enabled {
            self.parents.clear();
            self.blocked_pids.clear();
        } else if tree_changed {
            self.parents = app_info::parent_pids();
            let blocked = boost::blocked_pids(session_pids, &self.parents, own);
            if blocked != self.blocked_pids && !blocked.is_empty() {
                eprintln!("[amp] 这些进程的进程树里有本程序或别的应用，不能放大：{blocked:?}");
            }
            self.blocked_pids = blocked;
        }
        let blocked_apps: HashSet<&str> = session_pids
            .iter()
            .filter(|(pid, _)| self.blocked_pids.contains(pid))
            .map(|(_, app_id)| app_id.as_str())
            .collect();
        // 出错退出的放大线程（激活失败、设备被拔出等）记为失败。进程还在这个设备上出声（会话没过期）时
        // 一直算失败，换了设备或重新启动后再试。
        let failed = &mut self.failed_engines;
        self.engines.retain(|pid, engine| {
            let done = engine.is_done();
            if done {
                failed.insert((*pid, engine.device_id.clone()));
            }
            !done
        });
        let roots: Vec<(u32, &str, &str)> = self
            .sessions
            .values()
            .filter(|s| s.pid != 0 && s.pid != own && !s.is_expired())
            .map(|s| {
                let root = boost::capture_root(s.pid, session_pids, &self.parents);
                (root, s.device_id.as_str(), s.app.app_id.as_str())
            })
            .collect();
        failed.retain(|(pid, device)| roots.iter().any(|&(r, d, _)| r == *pid && d == device));
        let failed_apps: HashSet<&str> = roots
            .iter()
            .filter(|&&(r, d, _)| failed.contains(&(r, d.to_owned())))
            .map(|&(_, _, app_id)| app_id)
            .collect();
        self.boost_failed = failed_apps
            .iter()
            .chain(&blocked_apps)
            .filter(|a| matches!(self.amp.effect_of(a), Some(Effect::Boost(_))))
            .map(|a| (*a).to_owned())
            .collect();
        blocked_apps
            .into_iter()
            .chain(failed_apps)
            .map(str::to_owned)
            .collect()
    }

    /// 按放大、减小的比例和后台系数压低或还原各会话的音量，并记下已压低的会话（`ducked_sessions`）。
    /// 返回（增减了压低的应用，改了用户音量或比例），用来决定恢复文件何时写。
    fn write_ducked(
        &mut self,
        unboostable: &HashSet<String>,
        now: Instant,
        tree_changed: bool,
        own: u32,
    ) -> (bool, bool) {
        let target = |app_id: &str| effect(&self.amp, unboostable, app_id);
        // 按应用分组：会话标识和当前音量。
        let mut apps: HashMap<&str, Vec<(&str, f32)>> = HashMap::new();
        for (id, session) in &self.sessions {
            if session.pid == own {
                continue;
            }
            // 读不到音量通常是会话刚好退出，跳过。
            if let Ok(v) = session.volume() {
                apps.entry(session.app.app_id.as_str())
                    .or_default()
                    .push((id.as_str(), v.volume));
            }
        }

        // 会话音量压到用户音量的多少：放大、减小的比例再乘后台系数，都不用时为 `None`。
        let ratio_of = |app_id: &str| {
            let factor = self.background.get(app_id).map_or(1.0, |f| f.value(now));
            match target(app_id) {
                Some(effect) => Some(effect.ratio(self.amp.duck) * factor),
                None => (factor < 1.0).then_some(factor),
            }
        };
        let mut writes: Vec<(String, f32)> = Vec::new();
        let mut structural = false;
        let mut changed = false;
        for (app_id, sessions) in &apps {
            match (ratio_of(app_id), self.ducked.get(*app_id).copied()) {
                (Some(ratio), entry) => {
                    // 第一次压低：用户设的音量取各会话的最大值（与主窗口显示的一致）。
                    let mut entry = entry.unwrap_or_else(|| {
                        structural = true;
                        self.restored.remove(*app_id);
                        Ducked {
                            volume: sessions.iter().fold(0.0, |m, &(_, v)| m.max(v)),
                            ratio,
                        }
                    });
                    // 已压低的会话音量变了：在音量合成器等处被改了，当作用户设的新音量。
                    if let Some(&(_, v)) = sessions.iter().find(|&&(id, v)| {
                        self.ducked_sessions.contains(id) && !boost::same_volume(v, entry.level())
                    }) {
                        entry.volume = v;
                        changed = true;
                    }
                    if entry.ratio != ratio {
                        entry.ratio = ratio;
                        changed = true;
                    }
                    for &(id, v) in sessions {
                        if !boost::same_volume(v, entry.level()) {
                            writes.push((id.to_owned(), entry.level()));
                        }
                    }
                    self.ducked.insert((*app_id).to_owned(), entry);
                }
                // 不再放大、减小或后台静音：还原压低过的会话。没压低过、音量也不是压低值的（用户在本程序没运行时改过）不动。
                (None, Some(entry)) => {
                    for &(id, v) in sessions {
                        if self.ducked_sessions.contains(id) || boost::same_volume(v, entry.level())
                        {
                            writes.push((id.to_owned(), entry.volume));
                        }
                    }
                    self.ducked.remove(*app_id);
                    self.restored.insert((*app_id).to_owned(), entry);
                    structural = true;
                }
                // 会话增减时（如断开的设备又连上）：音量正好是压低值的会话是压低时断开、没还原到的。
                (None, None) if tree_changed => {
                    if let Some(entry) = self.restored.get(*app_id) {
                        for &(id, v) in sessions {
                            if boost::same_volume(v, entry.level()) {
                                writes.push((id.to_owned(), entry.volume));
                            }
                        }
                    }
                }
                (None, None) => {}
            }
        }
        for (id, volume) in writes {
            if let Some(session) = self.sessions.get(&id)
                && let Err(e) = session.set_volume(volume)
            {
                eprintln!("[amp] 无法设置会话音量：{e}");
            }
        }
        self.ducked_sessions = self
            .sessions
            .iter()
            .filter(|(_, s)| self.ducked.contains_key(&s.app.app_id) && s.pid != own)
            .map(|(id, _)| id.clone())
            .collect();
        (structural, changed)
    }

    /// 放大线程：要放大的应用里正在出声的进程，从同一应用最上层的会话进程录；不再要放大的停掉。
    fn sync_engines(
        &mut self,
        unboostable: &HashSet<String>,
        session_pids: &HashMap<u32, String>,
        own: u32,
    ) {
        let mut wanted: HashMap<u32, (String, f32)> = HashMap::new();
        for session in self.sessions.values() {
            if session.pid == 0 || session.pid == own || !session.is_active() {
                continue;
            }
            let Some(Effect::Boost(boost)) = effect(&self.amp, unboostable, &session.app.app_id)
            else {
                continue;
            };
            let root = boost::capture_root(session.pid, session_pids, &self.parents);
            wanted
                .entry(root)
                .or_insert_with(|| (session.device_id.clone(), boost / self.amp.duck));
        }
        self.engines.retain(|pid, engine| {
            wanted
                .get(pid)
                .is_some_and(|(device, _)| *device == engine.device_id)
        });
        // 放大失败的应用不在 `wanted` 里（`effect` 为 `None`），不会重试。
        for (pid, (device, gain)) in wanted {
            match self.engines.get(&pid) {
                Some(engine) => engine.set(gain, self.amp.limiter),
                None => {
                    let engine =
                        Engine::start(pid, device, gain, self.amp.limiter, self.tx.clone());
                    self.engines.insert(pid, engine);
                }
            }
        }
    }

    /// 重新算哪些应用算前台：前台进程和它没有窗口的子孙进程（`background::foreground_family`）里出声的
    /// 应用，以及和前台进程同一个 exe 的应用（浏览器的音频进程等）。文件资源管理器窗口在前台时只算资源管理器
    /// 自己：从开始菜单、桌面打开的程序都是它的子进程，否则只在托盘运行的应用都会算前台。
    pub(super) fn refresh_foreground(&mut self) {
        self.foreground_apps.clear();
        let Some(pid) = self.foreground else {
            return;
        };
        let foreground_app = app_info::app_id_of(pid);
        let family = if crate::foreground::shell_pid() == Some(pid) {
            HashSet::from([pid])
        } else {
            background::foreground_family(
                pid,
                &app_info::parent_pids(),
                &crate::foreground::pids_with_windows(),
            )
        };
        self.foreground_apps = self
            .sessions
            .values()
            .filter(|s| family.contains(&s.pid))
            .map(|s| s.app.app_id.clone())
            .collect();
        self.foreground_apps.insert(foreground_app);
    }

    /// 按设置和前台应用更新各应用后台系数的目标值，开着“音量渐变”时开始渐变。
    /// 应用刚出现、刚加入名单时直接用目标值，不渐变。
    fn update_background(&mut self, now: Instant) {
        let running: HashSet<&str> = self
            .sessions
            .values()
            .map(|s| s.app.app_id.as_str())
            .collect();
        let listed = &self.amp.background;
        // 退出的应用不再记；移出名单的恢复到 1 后不再记。
        self.background.retain(|app_id, f| {
            running.contains(app_id.as_str())
                && (listed.contains_key(app_id) || f.target() < 1.0 || f.is_fading())
        });
        for app_id in running {
            let target = match listed.get(app_id) {
                Some(&factor) if !self.foreground_apps.contains(app_id) => factor,
                _ => 1.0,
            };
            match self.background.get_mut(app_id) {
                Some(factor) => factor.set(target, self.amp.fade, now),
                None if listed.contains_key(app_id) => {
                    self.background
                        .insert(app_id.to_owned(), Factor::new(target));
                }
                None => {}
            }
        }
        if self.background.values().any(Factor::is_fading) {
            self.fade_due.get_or_insert(now + fade::TICK);
        }
    }

    /// 恢复文件要更新。`now`：增减了压低的应用，马上写；只改了音量的稍后写，拖动音量条时不频繁写文件。
    pub(super) fn mark_recovery(&mut self, now: bool) {
        let due = Instant::now()
            + if now {
                Duration::ZERO
            } else {
                RECOVERY_SAVE_DELAY
            };
        self.recovery_due = Some(self.recovery_due.map_or(due, |d| d.min(due)));
    }

    pub(super) fn save_recovery(&mut self) {
        self.recovery_due = None;
        if let Some(path) = &self.amp.recovery {
            boost::save_recovery(path, &self.ducked, &self.restored);
        }
    }
}

/// 应用要怎么处理；不能放大的应用（`unboostable`）不放大，也不压低（减小不录音，不受影响）。
fn effect(amp: &AmpConfig, unboostable: &HashSet<String>, app_id: &str) -> Option<Effect> {
    match amp.effect_of(app_id) {
        Some(Effect::Boost(_)) if unboostable.contains(app_id) => None,
        effect => effect,
    }
}
