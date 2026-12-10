//! 调试用的虚拟发声应用和虚拟输出设备（设置页“高级 › 调试”）：用来查看应用或设备很多时的界面。
//!
//! 只在发给前端的数据里追加（完整快照、设备列表、新建窗口注入的初始数据），音频线程、托盘和
//! 应用记录都看不到它们。数量只保存在内存中，重启后清零。对虚拟项的音量、静音、切换设备操作
//! 在命令入口直接返回成功，不交给音频线程。

use std::sync::atomic::{AtomicU32, Ordering};

use crate::audio::{AppAudio, AudioSnapshot, OutputDevice, OutputKind, VolumeState};

/// 虚拟项标识的前缀。
const PREFIX: &str = "virtual:";

/// 虚拟应用、虚拟设备各自的数量上限。
pub const MAX: u32 = 50;

#[derive(Default)]
pub struct Virtual {
    apps: AtomicU32,
    outputs: AtomicU32,
}

pub fn is_virtual(id: &str) -> bool {
    id.starts_with(PREFIX)
}

impl Virtual {
    pub fn set(&self, apps: u32, outputs: u32) {
        self.apps.store(apps.min(MAX), Ordering::SeqCst);
        self.outputs.store(outputs.min(MAX), Ordering::SeqCst);
    }

    pub fn counts(&self) -> (u32, u32) {
        (
            self.apps.load(Ordering::SeqCst),
            self.outputs.load(Ordering::SeqCst),
        )
    }

    /// 在快照末尾追加虚拟应用和虚拟设备。没有输出设备时不追加。
    pub fn decorate(&self, mut snapshot: AudioSnapshot) -> AudioSnapshot {
        if snapshot.device.is_none() {
            return snapshot;
        }
        let (apps, _) = self.counts();
        snapshot.apps.extend((1..=apps).map(|n| AppAudio {
            app_id: format!("{PREFIX}app-{n:02}"),
            name: format!("虚拟应用 {n:02}"),
            icon: None,
            process_name: Some(format!("virtual-{n:02}.exe")),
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
        }));
        snapshot.outputs = self.decorate_outputs(snapshot.outputs);
        snapshot
    }

    /// 在设备列表末尾追加虚拟设备。列表为空（没有输出设备）时不追加。
    pub fn decorate_outputs(&self, mut outputs: Vec<OutputDevice>) -> Vec<OutputDevice> {
        if outputs.is_empty() {
            return outputs;
        }
        let (_, count) = self.counts();
        outputs.extend((1..=count).map(|n| OutputDevice {
            id: format!("{PREFIX}output-{n:02}"),
            name: format!("虚拟设备 {n:02}"),
            kind: match n % 3 {
                0 => OutputKind::Display,
                1 => OutputKind::Speakers,
                _ => OutputKind::Headphones,
            },
            is_default: false,
            is_communications: false,
        }));
        outputs
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::DeviceInfo;

    fn snapshot(device: bool) -> AudioSnapshot {
        let state = VolumeState {
            volume: 1.0,
            muted: false,
        };
        AudioSnapshot {
            device: device.then(|| DeviceInfo {
                id: "real".into(),
                name: "扬声器".into(),
                master: state,
            }),
            outputs: if device {
                vec![OutputDevice {
                    id: "real".into(),
                    name: "扬声器".into(),
                    kind: OutputKind::Speakers,
                    is_default: true,
                    is_communications: true,
                }]
            } else {
                Vec::new()
            },
            apps: Vec::new(),
        }
    }

    #[test]
    fn 追加指定数量的虚拟项() {
        let v = Virtual::default();
        v.set(3, 2);
        let s = v.decorate(snapshot(true));
        assert_eq!(s.apps.len(), 3);
        assert_eq!(s.outputs.len(), 3);
        assert!(s.apps.iter().all(|a| is_virtual(&a.app_id)));
        assert!(!is_virtual(&s.outputs[0].id) && is_virtual(&s.outputs[2].id));
    }

    #[test]
    fn 默认不追加_没有设备时也不追加_数量有上限() {
        let v = Virtual::default();
        assert_eq!(v.decorate(snapshot(true)), snapshot(true));
        v.set(MAX + 10, 1);
        assert_eq!(v.counts(), (MAX, 1));
        assert_eq!(v.decorate(snapshot(false)), snapshot(false));
    }
}
