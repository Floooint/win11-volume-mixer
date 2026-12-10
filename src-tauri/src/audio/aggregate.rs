//! 会话按应用聚合，以及两次快照之间的差异计算。不依赖 Windows API，便于单元测试。

use std::collections::HashMap;

use super::app_info::AppInfo;
use super::types::{AppAudio, AudioSnapshot, DeviceInfo, OutputDevice, SessionInfo, VolumeState};

/// 聚合前的单个会话数据。
pub struct SessionData<'a> {
    pub app: &'a AppInfo,
    pub volume: VolumeState,
    /// 会话不在默认设备上时为所在设备的标识。
    pub other_output: Option<&'a str>,
    pub info: SessionInfo,
}

/// 一个应用的会话分布在哪些设备上，用来算 `AppAudio::other_outputs`。
#[derive(Default)]
struct Placement<'a> {
    /// 默认设备以外的设备：标识、上面有没有活跃会话。
    others: Vec<(&'a str, bool)>,
    /// 默认设备上有它的会话。
    on_default: bool,
}

/// 聚合规则：音量取各会话最大值；所有会话都静音才算静音；任一会话活跃即活跃。
/// 会话列表排序，避免会话表的遍历顺序变化被当成应用有变化。
///
/// `other_outputs` 只写应用真正从那里出声的设备：Windows 会一直留着应用在别的设备上开过的会话
/// （如网易云在每个设备上都开过），没在出声的不算。应用没在出声时，只有默认设备上没有它的会话
/// （被改到别的设备上播放）才列出它所在的设备，暂停时也看得出它会从哪里出声。
pub fn aggregate<'a>(sessions: impl IntoIterator<Item = SessionData<'a>>) -> Vec<AppAudio> {
    let mut apps: HashMap<&str, AppAudio> = HashMap::new();
    let mut placements: HashMap<&str, Placement> = HashMap::new();
    for session in sessions {
        let app = apps.entry(&session.app.app_id).or_insert_with(|| AppAudio {
            app_id: session.app.app_id.clone(),
            name: session.app.name.clone(),
            icon: session.app.icon.clone(),
            process_name: session.app.process_name.clone(),
            exe_path: session.app.exe_path.clone(),
            volume: VolumeState {
                volume: 0.0,
                muted: true,
            },
            active: false,
            sessions: Vec::new(),
            other_outputs: Vec::new(),
            boost_failed: false,
            background: false,
        });
        app.volume.volume = app.volume.volume.max(session.volume.volume);
        app.volume.muted &= session.volume.muted;
        app.active |= session.info.active;
        let placement = placements.entry(&session.app.app_id).or_default();
        match session.other_output {
            Some(id) => match placement.others.iter_mut().find(|(o, _)| *o == id) {
                Some((_, active)) => *active |= session.info.active,
                None => placement.others.push((id, session.info.active)),
            },
            None => placement.on_default = true,
        }
        app.sessions.push(session.info);
    }

    let mut apps: Vec<_> = apps.into_values().collect();
    for app in &mut apps {
        if let Some(placement) = placements.get(app.app_id.as_str()) {
            let idle_elsewhere = !app.active && !placement.on_default;
            app.other_outputs = placement
                .others
                .iter()
                .filter(|(_, active)| *active || idle_elsewhere)
                .map(|(id, _)| (*id).to_owned())
                .collect();
        }
        app.other_outputs.sort();
        app.sessions.sort();
    }
    apps.sort_by(|a, b| {
        b.active
            .cmp(&a.active)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.app_id.cmp(&b.app_id))
    });
    apps
}

/// 组音量按比例缩放：各应用的新音量 = 组音量 100% 时的音量 × 组音量。
pub fn scaled_volumes(apps: &[(String, f32)], group_volume: f32) -> Vec<(&str, f32)> {
    let group_volume = group_volume.clamp(0.0, 1.0);
    apps.iter()
        .map(|(app_id, full)| (app_id.as_str(), (full * group_volume).clamp(0.0, 1.0)))
        .collect()
}

/// 新旧快照之间需要推送给前端的变化。
#[derive(Debug, Default, PartialEq)]
pub struct Diff {
    pub master: Option<VolumeState>,
    pub outputs: Option<Vec<OutputDevice>>,
    pub upserts: Vec<AppAudio>,
    pub removals: Vec<String>,
}

#[cfg(test)]
impl Diff {
    pub fn is_empty(&self) -> bool {
        self.master.is_none()
            && self.outputs.is_none()
            && self.upserts.is_empty()
            && self.removals.is_empty()
    }
}

/// 设备变化不走差异推送，调用方应改为推送完整快照。
pub fn device_changed(old: Option<&DeviceInfo>, new: Option<&DeviceInfo>) -> bool {
    old.map(|d| &d.id) != new.map(|d| &d.id)
}

pub fn diff(old: &AudioSnapshot, new: &AudioSnapshot) -> Diff {
    let master = match (&old.device, &new.device) {
        (Some(old), Some(new)) if old.master != new.master => Some(new.master),
        _ => None,
    };
    let outputs = (old.outputs != new.outputs).then(|| new.outputs.clone());

    let old_apps: HashMap<&str, &AppAudio> = old
        .apps
        .iter()
        .map(|app| (app.app_id.as_str(), app))
        .collect();
    let upserts = new
        .apps
        .iter()
        .filter(|app| old_apps.get(app.app_id.as_str()) != Some(app))
        .cloned()
        .collect();

    let new_ids: std::collections::HashSet<&str> =
        new.apps.iter().map(|app| app.app_id.as_str()).collect();
    let removals = old
        .apps
        .iter()
        .filter(|app| !new_ids.contains(app.app_id.as_str()))
        .map(|app| app.app_id.clone())
        .collect();

    Diff {
        master,
        outputs,
        upserts,
        removals,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(app_id: &str, name: &str) -> AppInfo {
        AppInfo {
            app_id: app_id.into(),
            name: name.into(),
            icon: None,
            process_name: None,
            exe_path: None,
        }
    }

    fn vol(volume: f32, muted: bool) -> VolumeState {
        VolumeState { volume, muted }
    }

    fn session(app: &AppInfo, volume: f32, muted: bool, active: bool) -> SessionData<'_> {
        SessionData {
            app,
            volume: vol(volume, muted),
            other_output: None,
            info: SessionInfo {
                pid: 1,
                device_id: "dev".into(),
                guid: None,
                grouping: "g".into(),
                active,
            },
        }
    }

    #[test]
    fn 记下默认设备以外的输出设备() {
        let discord = info("discord", "Discord");
        let on = |device, active| SessionData {
            other_output: Some(device),
            ..session(&discord, 1.0, false, active)
        };
        let apps = aggregate([
            on("headset", true),
            session(&discord, 1.0, false, false),
            on("cable", true),
            on("headset", false),
        ]);
        assert_eq!(apps[0].other_outputs, ["cable", "headset"], "去重并排序");

        let edge = info("edge", "Edge");
        let apps = aggregate([session(&edge, 1.0, false, true)]);
        assert!(apps[0].other_outputs.is_empty());
    }

    #[test]
    fn 别的设备上没在出声的会话不算输出到那里() {
        let music = info("music", "Music");
        let on = |device, active| SessionData {
            other_output: Some(device),
            ..session(&music, 1.0, false, active)
        };
        // 在默认设备上播放，另外几个设备上只是留着以前开过的会话。
        let apps = aggregate([
            session(&music, 1.0, false, true),
            on("cable", false),
            on("pico", false),
        ]);
        assert!(apps[0].other_outputs.is_empty());

        // 同时在别的设备上出声时只写那一个。
        let apps = aggregate([
            session(&music, 1.0, false, true),
            on("cable", true),
            on("pico", false),
        ]);
        assert_eq!(apps[0].other_outputs, ["cable"]);

        // 都没在出声：默认设备上有会话时不写，没有时（被改到别的设备上）写它所在的设备。
        let apps = aggregate([session(&music, 1.0, false, false), on("cable", false)]);
        assert!(apps[0].other_outputs.is_empty());
        let apps = aggregate([on("cable", false), on("pico", false)]);
        assert_eq!(apps[0].other_outputs, ["cable", "pico"]);
    }

    #[test]
    fn 同一应用的多个会话合并为一项() {
        let edge = info("edge.exe", "Edge");
        let apps = aggregate([
            session(&edge, 0.3, false, false),
            session(&edge, 0.8, true, true),
        ]);
        assert_eq!(apps.len(), 1);
        let app = &apps[0];
        assert_eq!(app.volume.volume, 0.8, "音量取最大值");
        assert!(!app.volume.muted, "只有部分会话静音时不算静音");
        assert!(app.active, "任一会话活跃即活跃");
        assert_eq!(app.sessions.len(), 2);
    }

    #[test]
    fn 会话列表顺序与遍历顺序无关() {
        let edge = info("edge.exe", "Edge");
        let with_pid = |pid| SessionData {
            info: SessionInfo {
                pid,
                ..session(&edge, 1.0, false, true).info
            },
            ..session(&edge, 1.0, false, true)
        };
        let a = aggregate([with_pid(2), with_pid(1)]);
        let b = aggregate([with_pid(1), with_pid(2)]);
        assert_eq!(a, b);
    }

    #[test]
    fn 组音量按比例缩放组内应用() {
        let apps = [("a".to_string(), 1.0), ("b".to_string(), 0.5)];
        assert_eq!(scaled_volumes(&apps, 0.5), [("a", 0.5), ("b", 0.25)]);
        assert_eq!(scaled_volumes(&apps, 1.0), [("a", 1.0), ("b", 0.5)]);
        assert_eq!(
            scaled_volumes(&apps, 2.0),
            [("a", 1.0), ("b", 0.5)],
            "超出范围按 100%"
        );
    }

    #[test]
    fn 所有会话都静音才算静音() {
        let edge = info("edge.exe", "Edge");
        let apps = aggregate([
            session(&edge, 0.3, true, false),
            session(&edge, 0.5, true, false),
        ]);
        assert!(apps[0].volume.muted);
    }

    #[test]
    fn 活跃应用在前再按名称排序() {
        let a = info("a", "alpha");
        let b = info("b", "Beta");
        let c = info("c", "charlie");
        let apps = aggregate([
            session(&c, 1.0, false, false),
            session(&b, 1.0, false, true),
            session(&a, 1.0, false, false),
        ]);
        let names: Vec<_> = apps.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(names, ["Beta", "alpha", "charlie"]);
    }

    fn snapshot(master: VolumeState, apps: Vec<AppAudio>) -> AudioSnapshot {
        AudioSnapshot {
            device: Some(DeviceInfo {
                id: "dev".into(),
                name: "扬声器".into(),
                master,
            }),
            outputs: Vec::new(),
            apps,
        }
    }

    #[test]
    fn 无变化时差异为空() {
        let edge = info("edge", "Edge");
        let apps = aggregate([session(&edge, 0.5, false, true)]);
        let old = snapshot(vol(0.3, false), apps.clone());
        let new = snapshot(vol(0.3, false), apps);
        assert!(diff(&old, &new).is_empty());
    }

    #[test]
    fn 差异包含总音量变化新增修改和移除() {
        let edge = info("edge", "Edge");
        let music = info("music", "Music");
        let steam = info("steam", "Steam");
        let old = snapshot(
            vol(0.3, false),
            aggregate([
                session(&edge, 0.5, false, true),
                session(&steam, 1.0, false, false),
            ]),
        );
        let new = snapshot(
            vol(0.4, false),
            aggregate([
                session(&edge, 0.6, false, true),
                session(&music, 1.0, false, true),
            ]),
        );

        let d = diff(&old, &new);
        assert_eq!(d.master, Some(vol(0.4, false)));
        let mut upserted: Vec<_> = d.upserts.iter().map(|app| app.app_id.as_str()).collect();
        upserted.sort();
        assert_eq!(upserted, ["edge", "music"]);
        assert_eq!(d.removals, ["steam"]);
    }

    #[test]
    fn 设备编号不同才算设备变化() {
        let a = snapshot(vol(0.3, false), vec![]);
        let mut b = a.clone();
        b.device.as_mut().unwrap().master = vol(0.9, true);
        assert!(!device_changed(a.device.as_ref(), b.device.as_ref()));

        b.device.as_mut().unwrap().id = "other".into();
        assert!(device_changed(a.device.as_ref(), b.device.as_ref()));
        assert!(device_changed(a.device.as_ref(), None));
    }
}
