//! 本程序发起的音量、静音修改，以及音量渐变。

use std::time::Instant;

use super::{FadeTarget, State, app_stopped};
use crate::audio::FadeTime;
use crate::audio::background::Factor;
use crate::audio::fade::{self, Fade};
use crate::audio::types::VolumeState;
use crate::error::AppResult;

impl State {
    /// 本程序发起的音量修改，`fade` 见 [`Command`](crate::audio::Command)。
    pub(super) fn set_volume(
        &mut self,
        target: FadeTarget,
        volume: f32,
        fade: FadeTime,
    ) -> AppResult<()> {
        let now = Instant::now();
        if let Some(f) = self.fades.get_mut(&target) {
            match fade {
                // 从当前位置重新开始；静音途中只改静音后写回的音量。
                Some(duration) if f.mute_restore.is_none() => {
                    *f = Fade::new(f.value(now), volume, duration, now);
                }
                _ => f.retarget(volume),
            }
            return Ok(());
        }
        if let Some(duration) = fade {
            let current = self.volume_of(&target)?.volume;
            if current != volume {
                self.start_fade(target, Fade::new(current, volume, duration, now));
                return Ok(());
            }
        }
        self.write_volume(&target, volume)
    }

    /// 本程序发起的静音、取消静音。渐变时静音先降到 0 再静音，取消静音先把音量设为 0 再升上去，
    /// 音量合成器里的数值跟着变，结束后回到原来的音量。
    pub(super) fn set_mute(
        &mut self,
        target: FadeTarget,
        muted: bool,
        fade: FadeTime,
    ) -> AppResult<()> {
        let now = Instant::now();
        if let Some(f) = self.fades.remove(&target) {
            // 正在往同一个方向变：不用再做什么。
            if muted == f.mute_restore.is_some() {
                self.fades.insert(target, f);
                return Ok(());
            }
            // 还没真正静音（静音只在降到 0 之后），从当前位置转向。
            let (from, volume) = (f.value(now), f.end_volume());
            return match fade {
                Some(duration) if muted => {
                    self.start_fade(target, Fade::to_mute(from, volume, duration, now));
                    Ok(())
                }
                Some(duration) => {
                    self.start_fade(target, Fade::new(from, volume, duration, now));
                    Ok(())
                }
                None => self
                    .write_volume(&target, volume)
                    .and_then(|()| self.write_mute(&target, muted)),
            };
        }
        let Some(duration) = fade else {
            return self.write_mute(&target, muted);
        };
        let current = self.volume_of(&target)?;
        if current.muted == muted || current.volume == 0.0 {
            return self.write_mute(&target, muted);
        }
        if muted {
            self.start_fade(
                target,
                Fade::to_mute(current.volume, current.volume, duration, now),
            );
        } else {
            self.write_volume(&target, 0.0)?;
            self.write_mute(&target, false)?;
            self.start_fade(target, Fade::new(0.0, current.volume, duration, now));
        }
        Ok(())
    }

    fn start_fade(&mut self, target: FadeTarget, fade: Fade) {
        self.fades.insert(target, fade);
        self.fade_due
            .get_or_insert_with(|| Instant::now() + fade::TICK);
    }

    /// 每个渐变走一步，到终点的结束。应用退出、设备断开等写入失败时停下。
    pub(super) fn step_fades(&mut self) {
        let now = Instant::now();
        for (target, fade) in std::mem::take(&mut self.fades) {
            if fade.is_done(now) {
                let result = self.finish_fade(&target, &fade);
                self.log_app_err(result);
            } else if self.write_volume(&target, fade.value(now)).is_ok() {
                self.fades.insert(target, fade);
            }
        }
        // 后台系数在 `sync_amp` 里按此刻的值写进会话，到头的这一步写终点值。
        if self.background.values().any(Factor::is_fading) {
            self.sync_amp(false);
            self.background
                .values_mut()
                .for_each(|f| f.finish_if_done(now));
        }
        let fading = !self.fades.is_empty() || self.background.values().any(Factor::is_fading);
        self.fade_due = fading.then(|| now + fade::TICK);
    }

    /// 直接写入渐变结束后的状态。
    pub(super) fn finish_fade(&mut self, target: &FadeTarget, fade: &Fade) -> AppResult<()> {
        match fade.mute_restore {
            Some(restore) => self
                .write_mute(target, true)
                .and_then(|()| self.write_volume(target, restore)),
            None => self.write_volume(target, fade.end_volume()),
        }
    }

    pub(super) fn finish_fades(&mut self) {
        for (target, fade) in std::mem::take(&mut self.fades) {
            let result = self.finish_fade(&target, &fade);
            self.log_app_err(result);
        }
        self.fade_due = None;
    }

    /// 音量和静音状态，同主窗口显示的：应用取各会话中最大的音量，全部静音才算静音；被压低的取用户设的音量；
    /// 渐变中的取渐变结束后的。
    pub(super) fn volume_of(&self, target: &FadeTarget) -> AppResult<VolumeState> {
        let mut state = match target {
            FadeTarget::Master => self.device()?.master()?,
            FadeTarget::App(app_id) => {
                let mut state: Option<VolumeState> = None;
                for session in self.sessions.values().filter(|s| s.app.app_id == *app_id) {
                    let Ok(v) = session.volume() else { continue };
                    state = Some(match state {
                        Some(s) => VolumeState {
                            volume: s.volume.max(v.volume),
                            muted: s.muted && v.muted,
                        },
                        None => v,
                    });
                }
                let mut state = state.ok_or_else(app_stopped)?;
                if let Some(entry) = self.ducked.get(app_id) {
                    state.volume = entry.volume;
                }
                state
            }
        };
        if let Some(fade) = self.fades.get(target) {
            fade.show(&mut state);
        }
        Ok(state)
    }

    fn write_volume(&mut self, target: &FadeTarget, volume: f32) -> AppResult<()> {
        match target {
            FadeTarget::Master => Ok(self.device()?.set_master_volume(volume)?),
            FadeTarget::App(app_id) => self.set_app_volume(app_id, volume),
        }
    }

    fn write_mute(&self, target: &FadeTarget, muted: bool) -> AppResult<()> {
        match target {
            FadeTarget::Master => Ok(self.device()?.set_master_mute(muted)?),
            FadeTarget::App(app_id) => self.for_app_sessions(app_id, |s| s.set_mute(muted)),
        }
    }

    pub(super) fn log_app_err(&self, result: AppResult<()>) {
        if let Err(e) = result {
            eprintln!("[audio] 音量渐变：{}", e.message);
        }
    }
}
