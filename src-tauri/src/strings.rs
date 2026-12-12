//! 后端用到的界面文案（托盘菜单、错误提示、窗口标题等），与前端共用 src/strings.json。
//! 编译时嵌入程序，改文案只需改那一个文件。这里只声明后端用到的字段，其余字段忽略。
//! 开发日志（`eprintln!`）不是界面文案，仍写在代码中。

use std::sync::LazyLock;

use serde::Deserialize;

static STRINGS: LazyLock<Strings> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/strings.json"))
        .expect("src/strings.json 格式错误或缺少后端用到的文案")
});

/// 后端用到的文案。
pub fn t() -> &'static Strings {
    &STRINGS
}

/// 填入文案中的 `{name}` 这类占位符，与前端 `src/lib/strings.ts` 的 `fmt` 相同。
pub fn fmt(text: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
    let mut result = text.to_string();
    for (key, value) in values {
        result = result.replace(&format!("{{{key}}}"), &value.to_string());
    }
    result
}

#[derive(Deserialize)]
pub struct Strings {
    pub common: Common,
    pub names: Names,
    pub windows: Windows,
    pub tray: Tray,
    pub errors: Errors,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Common {
    pub app_name: String,
    pub settings: String,
    pub mute: String,
    pub output_devices: String,
    pub no_output_device: String,
    pub volume_mixer: String,
    pub sound_settings: String,
    pub more_sound_settings: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Names {
    pub system_sounds: String,
    pub unknown_device: String,
    pub unknown_app: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Windows {
    pub details_title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tray {
    pub open: String,
    pub quit: String,
    pub tooltip: String,
    pub tooltip_muted: String,
    pub mic_mute: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Errors {
    pub save_settings: String,
    pub autostart: String,
    pub audio_thread_down: String,
    pub switch_output: String,
    pub no_device: String,
    pub app_stopped: String,
    pub audio_failure: String,
    pub no_settings_file: String,
    pub file_not_found: String,
    pub folder_not_found: String,
    pub cannot_open_folder: String,
    pub cannot_open: String,
    pub unsupported_link: String,
    pub shortcut_invalid: String,
    pub shortcut_taken: String,
    pub update_check: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 文案文件包含后端用到的所有文案() {
        // 缺少字段或 JSON 格式错误时，程序启动后第一次用到文案就会崩溃，这里提前发现。
        let strings = t();
        assert!(!strings.common.app_name.is_empty());
        assert!(strings.tray.tooltip.contains("{name}"));
    }

    #[test]
    fn 填入占位符() {
        assert_eq!(
            fmt("{name}：{volume}%", &[("name", &"扬声器"), ("volume", &36)]),
            "扬声器：36%"
        );
        assert_eq!(fmt("没有占位符", &[("x", &1)]), "没有占位符");
    }
}
