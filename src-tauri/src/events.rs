//! 推送给前端的事件，由 tauri-specta 生成对应的 TS 监听函数。

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::audio::{AppAudio, AudioSnapshot, OutputDevice, Update, VolumeState};
use crate::debug_virtual::Virtual;

/// 设备切换或需要整体重建时推送完整状态。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "audio://snapshot")]
pub struct AudioSnapshotEvent(pub AudioSnapshot);

/// 系统总音量被外部修改。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "audio://master")]
pub struct MasterChangedEvent(pub VolumeState);

/// 输出设备列表变化（插拔、改名、默认通信设备变化）。默认设备变化时推送完整快照。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "audio://outputs")]
pub struct OutputsChangedEvent(pub Vec<OutputDevice>);

/// 应用出现或状态变化。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "audio://app-upsert")]
pub struct AppUpsertEvent(pub AppAudio);

/// 应用的最后一个会话退出。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
#[tauri_specta(event_name = "audio://app-remove")]
pub struct AppRemoveEvent {
    pub app_id: String,
}

/// 设置已保存。主窗口和设置窗口各有一份设置，另一个窗口收到后重新读取。
/// 不带设置内容：带上时 tauri-specta 生成的转换代码无法通过类型检查。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "settings://changed")]
pub struct SettingsChangedEvent;

/// 设置窗口打开或关闭。打开期间主窗口不会自动隐藏，主界面据此把图钉按钮显示为定住。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "settings://window")]
pub struct SettingsWindowEvent {
    pub open: bool,
}

/// 让已经打开的设置窗口切换到指定的一页（如主界面右键“打开设备列表”）。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "settings://page")]
pub struct SettingsPageEvent {
    pub page: String,
}

pub fn emit(app: &AppHandle, update: Update) {
    // 调试用的虚拟应用、虚拟设备只加在发给前端的数据里（见 `debug_virtual.rs`）。
    let debug = app.state::<Virtual>();
    let result = match update {
        Update::Snapshot(snapshot) => AudioSnapshotEvent(debug.decorate(snapshot)).emit(app),
        Update::Master(master) => MasterChangedEvent(master).emit(app),
        Update::Outputs(outputs) => OutputsChangedEvent(debug.decorate_outputs(outputs)).emit(app),
        Update::AppUpsert(audio) => AppUpsertEvent(audio).emit(app),
        Update::AppRemove(app_id) => AppRemoveEvent { app_id }.emit(app),
        // 只用于托盘，由 lib.rs 转给 tray 模块，不推送给前端。
        Update::MasterStatus(_) | Update::TrayOutputs(_) | Update::MicStatus(_) => Ok(()),
    };
    if let Err(e) = result {
        eprintln!("[events] 推送失败：{e}");
    }
}
