//! 用过声音的应用和连接过的输出设备，记入设置（`Settings::seen_apps` / `seen_outputs`），
//! 设置页据此显示没在运行的应用和已断开的设备。
//! - 应用：出现（或名称、路径、图标变化）和退出时记录；程序退出时也记一次，更新运行中应用的时间。
//! - 设备：连接（或名称、类型变化）和断开时记录。
//!
//! 只记应用和设备的信息与最近出现的时间，不记音量；调节音量不写入设置文件。
//! 以 PID 标识的应用（打不开进程）不记录：进程重启后 PID 会变。
//! 设置项 `recordAppHistory` 关闭时不记录应用（设备照常记录）。
//!
//! 记录先放进 `AppHistory::pending`，由写盘线程合并约 `WRITE_DELAY` 后一次写入：`observe` 在音频线程
//! 上调用，同步写文件（带 `sync_all`）遇到磁盘慢或杀毒软件扫描时会卡住调音量和推送。

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Runtime};
use tauri_specta::Event;

use crate::audio::{AppAudio, OutputDevice, Update};
use crate::config::{Config, MAX_SEEN_APPS, MAX_SEEN_OUTPUTS, SeenApp, SeenOutput};
use crate::error::AppResult;

/// 正在运行的应用（任一输出设备上有会话的）和已连接的输出设备，Tauri 全局状态。
#[derive(Default)]
pub struct AppHistory {
    running: Mutex<HashMap<String, AppAudio>>,
    connected: Mutex<HashMap<String, OutputDevice>>,
    /// 还没写入设置的记录，见模块说明。
    pending: Mutex<Records>,
    /// 已有写盘线程在等待合并窗口结束。
    scheduled: AtomicBool,
    /// 写入期间持有：程序退出时等进行中的写入完成再写最后一次，不与它交错。
    writing: Mutex<()>,
}

/// 记录合并多久后写入设置文件。
const WRITE_DELAY: Duration = Duration::from_millis(1500);

/// 要写入设置的记录。
#[derive(Default)]
struct Records {
    apps: Vec<SeenApp>,
    outputs: Vec<SeenOutput>,
}

impl Records {
    /// 并入较新的记录，同一应用或设备只保留最新的一条。
    fn extend(&mut self, newer: Records) {
        upsert(&mut self.apps, newer.apps, |a| &a.app_id);
        upsert(&mut self.outputs, newer.outputs, |o| &o.id);
    }

    fn is_empty(&self) -> bool {
        self.apps.is_empty() && self.outputs.is_empty()
    }
}

fn upsert<T>(list: &mut Vec<T>, newer: Vec<T>, id: impl Fn(&T) -> &String) {
    let ids: HashSet<String> = newer.iter().map(|r| id(r).clone()).collect();
    list.retain(|old| !ids.contains(id(old)));
    list.extend(newer);
}

/// 音频状态变化时调用（音频线程），有需要记录的变化时安排写入设置并通知设置窗口。
pub fn observe<R: Runtime>(app: &AppHandle<R>, update: &Update) {
    let now = now_ms();
    let config = app.state::<Config>();
    let history = app.state::<AppHistory>();
    let mut records = Records::default();
    match update {
        // 启动后第一次读取，或切换了输出设备：不在新列表中的应用视为退出。
        Update::Snapshot(snapshot) => {
            if let Ok(mut running) = history.running.lock() {
                let ids: HashSet<&str> = snapshot.apps.iter().map(|a| a.app_id.as_str()).collect();
                records.apps.extend(
                    running
                        .values()
                        .filter(|old| !ids.contains(old.app_id.as_str()))
                        .map(|old| app_record(old, now)),
                );
                let stored = config.read(|s| s.seen_apps.clone());
                records.apps.extend(
                    snapshot
                        .apps
                        .iter()
                        .filter(|app| !running.contains_key(&app.app_id))
                        .filter(|app| app_changed(&stored, app))
                        .map(|app| app_record(app, now)),
                );
                *running = snapshot
                    .apps
                    .iter()
                    .map(|app| (app.app_id.clone(), app.clone()))
                    .collect();
            }
            records.outputs = observe_outputs(app, &snapshot.outputs, now);
        }
        Update::Outputs(outputs) => records.outputs = observe_outputs(app, outputs, now),
        Update::AppUpsert(audio) => {
            let appeared = history.running.lock().is_ok_and(|mut running| {
                running
                    .insert(audio.app_id.clone(), audio.clone())
                    .is_none()
            });
            if appeared && config.read(|s| app_changed(&s.seen_apps, audio)) {
                records.apps.push(app_record(audio, now));
            }
        }
        Update::AppRemove(app_id) => {
            let old = history
                .running
                .lock()
                .ok()
                .and_then(|mut running| running.remove(app_id));
            if let Some(old) = old {
                records.apps.push(app_record(&old, now));
            }
        }
        _ => {}
    }
    schedule(app, records);
}

/// 输出设备列表变化：断开的设备记下断开时间，新连接的设备第一次见到或名称、类型变了时记下。
fn observe_outputs<R: Runtime>(
    app: &AppHandle<R>,
    outputs: &[OutputDevice],
    now: f64,
) -> Vec<SeenOutput> {
    let history = app.state::<AppHistory>();
    let Ok(mut connected) = history.connected.lock() else {
        return Vec::new();
    };
    let ids: HashSet<&str> = outputs.iter().map(|o| o.id.as_str()).collect();
    let mut records: Vec<_> = connected
        .values()
        .filter(|old| !ids.contains(old.id.as_str()))
        .map(|old| output_record(old, now))
        .collect();
    let stored = app.state::<Config>().read(|s| s.seen_outputs.clone());
    records.extend(
        outputs
            .iter()
            .filter(|o| !connected.contains_key(&o.id))
            .filter(|o| output_changed(&stored, o))
            .map(|o| output_record(o, now)),
    );
    *connected = outputs.iter().map(|o| (o.id.clone(), o.clone())).collect();
    records
}

/// 程序退出前调用：把正在运行的应用和已连接的设备记为此刻出现过。
pub fn flush<R: Runtime>(app: &AppHandle<R>) {
    let now = now_ms();
    let history = app.state::<AppHistory>();
    let records = Records {
        apps: history
            .running
            .lock()
            .map(|running| running.values().map(|a| app_record(a, now)).collect())
            .unwrap_or_default(),
        outputs: history
            .connected
            .lock()
            .map(|connected| connected.values().map(|o| output_record(o, now)).collect())
            .unwrap_or_default(),
    };
    let _writing = history.writing.lock();
    let mut pending = history
        .pending
        .lock()
        .map(|mut p| std::mem::take(&mut *p))
        .unwrap_or_default();
    pending.extend(records);
    save(app, pending);
}

/// 清空应用记录（设置页“应用”的“清空记录”）。正在运行的应用仍显示在列表中，退出时重新记下。
pub fn clear_apps<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Ok(mut pending) = app.state::<AppHistory>().pending.lock() {
        pending.apps.clear();
    }
    app.state::<Config>().update(|s| s.seen_apps.clear())?;
    notify(app);
    Ok(())
}

/// 删除一个应用的记录（设置页“应用”列表的右键菜单）。应用正在运行时退出后会重新记下。
pub fn remove_app<R: Runtime>(app: &AppHandle<R>, app_id: &str) -> AppResult<()> {
    if let Ok(mut pending) = app.state::<AppHistory>().pending.lock() {
        pending.apps.retain(|r| r.app_id != app_id);
    }
    app.state::<Config>()
        .update(|s| s.seen_apps.retain(|seen| seen.app_id != app_id))?;
    notify(app);
    Ok(())
}

/// 清空设备记录（设置页“设备列表”的“清空记录”）。已连接的设备仍在列表中，断开时重新记下；
/// 常用、隐藏、重命名过的设备另有记录，断开后也仍然显示。
pub fn clear_outputs<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    if let Ok(mut pending) = app.state::<AppHistory>().pending.lock() {
        pending.outputs.clear();
    }
    app.state::<Config>().update(|s| s.seen_outputs.clear())?;
    notify(app);
    Ok(())
}

/// 撤销清空记录：放回清空前的记录。清空后新记下的较新，排在前面并替换同一应用或设备的旧记录。
pub fn restore<R: Runtime>(
    app: &AppHandle<R>,
    apps: Vec<SeenApp>,
    outputs: Vec<SeenOutput>,
) -> AppResult<()> {
    app.state::<Config>().update(|s| {
        let newer = std::mem::replace(&mut s.seen_apps, apps);
        merge(&mut s.seen_apps, newer, |a| &a.app_id, MAX_SEEN_APPS);
        let newer = std::mem::replace(&mut s.seen_outputs, outputs);
        merge(&mut s.seen_outputs, newer, |o| &o.id, MAX_SEEN_OUTPUTS);
    })?;
    notify(app);
    Ok(())
}

/// 把记录放进待写列表；还没有写盘线程在等待时启动一个，`WRITE_DELAY` 后写入期间攒下的全部记录。
fn schedule<R: Runtime>(app: &AppHandle<R>, records: Records) {
    if records.is_empty() {
        return;
    }
    let history = app.state::<AppHistory>();
    if let Ok(mut pending) = history.pending.lock() {
        pending.extend(records);
    }
    if history.scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("app-history".into())
        .spawn(move || {
            std::thread::sleep(WRITE_DELAY);
            let history = app.state::<AppHistory>();
            // 先清标记再取记录：取走之后新到的记录会启动下一个写盘线程，不会漏掉。
            history.scheduled.store(false, Ordering::SeqCst);
            let _writing = history.writing.lock();
            let records = history
                .pending
                .lock()
                .map(|mut p| std::mem::take(&mut *p))
                .unwrap_or_default();
            save(&app, records);
        });
    if let Err(e) = spawned {
        eprintln!("[app_history] 无法创建写盘线程：{e}");
        history.scheduled.store(false, Ordering::SeqCst);
    }
}

fn save<R: Runtime>(app: &AppHandle<R>, mut records: Records) {
    if app.state::<Config>().read(|s| s.record_app_history) {
        records.apps.retain(|r| !r.app_id.starts_with("pid:"));
    } else {
        records.apps.clear();
    }
    if records.apps.is_empty() && records.outputs.is_empty() {
        return;
    }
    let result = app.state::<Config>().update(|s| {
        merge(&mut s.seen_apps, records.apps, |a| &a.app_id, MAX_SEEN_APPS);
        merge(
            &mut s.seen_outputs,
            records.outputs,
            |o| &o.id,
            MAX_SEEN_OUTPUTS,
        );
    });
    match result {
        Ok(()) => notify(app),
        Err(e) => eprintln!("[app_history] 保存应用和设备记录失败：{}", e.message),
    }
}

/// 设置窗口打开着时让它重新读取设置；主窗口用不到这些记录，不通知。
fn notify<R: Runtime>(app: &AppHandle<R>) {
    if let Err(e) = crate::events::SettingsChangedEvent.emit_to(app, crate::settings_window::LABEL)
    {
        eprintln!("[app_history] 通知设置窗口失败：{e}");
    }
}

/// 新记录放在最前面（替换同一标识的旧记录），超出 `max` 个时去掉最旧的。
fn merge<T>(list: &mut Vec<T>, records: Vec<T>, id: impl Fn(&T) -> &String, max: usize) {
    if records.is_empty() {
        return;
    }
    let ids: HashSet<String> = records.iter().map(|r| id(r).clone()).collect();
    list.retain(|old| !ids.contains(id(old)));
    list.splice(0..0, records);
    list.truncate(max);
}

/// 应用出现时，只有第一次见到或名称、路径、图标变了才需要写入。
fn app_changed(stored: &[SeenApp], app: &AppAudio) -> bool {
    stored
        .iter()
        .find(|s| s.app_id == app.app_id)
        .is_none_or(|s| {
            s.name != app.name
                || s.icon != app.icon
                || s.process_name != app.process_name
                || s.exe_path != app.exe_path
        })
}

/// 设备连接时，只有第一次见到或名称、类型变了才需要写入。
fn output_changed(stored: &[SeenOutput], output: &OutputDevice) -> bool {
    stored
        .iter()
        .find(|s| s.id == output.id)
        .is_none_or(|s| s.name != output.name || s.kind != output.kind)
}

fn app_record(app: &AppAudio, now: f64) -> SeenApp {
    SeenApp {
        app_id: app.app_id.clone(),
        name: app.name.clone(),
        icon: app.icon.clone(),
        process_name: app.process_name.clone(),
        exe_path: app.exe_path.clone(),
        last_seen: now,
    }
}

fn output_record(output: &OutputDevice, now: f64) -> SeenOutput {
    SeenOutput {
        id: output.id.clone(),
        name: output.name.clone(),
        kind: output.kind,
        last_seen: now,
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::{OutputKind, VolumeState};

    fn audio(app_id: &str, name: &str) -> AppAudio {
        AppAudio {
            app_id: app_id.into(),
            name: name.into(),
            icon: None,
            process_name: Some(format!("{name}.exe")),
            exe_path: None,
            volume: VolumeState {
                volume: 0.5,
                muted: false,
            },
            active: false,
            sessions: Vec::new(),
            other_outputs: Vec::new(),
            boost_failed: false,
            background: false,
        }
    }

    fn output(id: &str, name: &str) -> OutputDevice {
        OutputDevice {
            id: id.into(),
            name: name.into(),
            kind: OutputKind::Speakers,
            is_default: false,
            is_communications: false,
        }
    }

    fn merge_apps(list: &mut Vec<SeenApp>, records: Vec<SeenApp>) {
        merge(list, records, |a| &a.app_id, MAX_SEEN_APPS);
    }

    #[test]
    fn 新记录排在最前并替换旧记录() {
        let mut list = vec![
            app_record(&audio("a", "A"), 1.0),
            app_record(&audio("b", "B"), 1.0),
        ];
        merge_apps(&mut list, vec![app_record(&audio("b", "B"), 2.0)]);
        let ids: Vec<_> = list.iter().map(|s| s.app_id.as_str()).collect();
        assert_eq!(ids, ["b", "a"]);
        assert_eq!(list[0].last_seen, 2.0);
    }

    #[test]
    fn 超出数量时去掉最旧的() {
        let mut list: Vec<_> = (0..MAX_SEEN_APPS)
            .map(|i| app_record(&audio(&i.to_string(), "x"), 1.0))
            .collect();
        merge_apps(&mut list, vec![app_record(&audio("new", "x"), 2.0)]);
        assert_eq!(list.len(), MAX_SEEN_APPS);
        assert_eq!(list[0].app_id, "new");
        assert!(
            !list
                .iter()
                .any(|s| s.app_id == (MAX_SEEN_APPS - 1).to_string())
        );
    }

    #[test]
    fn 应用信息没变时不需要写入() {
        let stored = vec![app_record(&audio("a", "A"), 1.0)];
        let mut louder = audio("a", "A");
        louder.volume.volume = 0.9;
        louder.active = true;
        assert!(!app_changed(&stored, &louder), "只是音量、播放状态不同");
        assert!(app_changed(&stored, &audio("a", "A2")), "改了名");
        assert!(app_changed(&stored, &audio("b", "B")), "第一次见到");
    }

    #[test]
    fn 设备信息没变时不需要写入() {
        let stored = vec![output_record(&output("a", "音箱"), 1.0)];
        let mut default = output("a", "音箱");
        default.is_default = true;
        assert!(!output_changed(&stored, &default), "只是成了默认设备");
        assert!(output_changed(&stored, &output("a", "耳机")), "改了名");
        assert!(output_changed(&stored, &output("b", "音箱")), "第一次见到");
    }
}
