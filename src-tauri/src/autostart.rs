//! 开机自启：登录后启动到托盘（本程序启动时本来就不弹出窗口）。
//! 是否已开启以系统中的注册（注册表 Run 项）为准；用户的选择另记在设置项 `autostart` 中，
//! 启动时据此修复注册（`repair`）：
//! - 覆盖安装时安装包默认先卸载旧版本，旧版的卸载程序会删掉 Run 项；
//! - 便携版文件名带版本号，换成新版后 Run 项仍指向旧文件。
//!
//! 首次运行时不自动开启，而是在快速入门的最后一步选择（见 `settings_window::request_quickstart`）。

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_autostart::ManagerExt;
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW,
};
use windows_core::{HSTRING, w};

use crate::config::Config;
use crate::error::{AppError, AppResult, ErrorCode};

/// 与 `tauri-plugin-autostart`（auto-launch）使用的位置相同。
const RUN_KEY: windows_core::PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");

pub fn is_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

pub fn set_enabled<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> AppResult<()> {
    let launcher = app.autolaunch();
    let result = if enabled {
        launcher.enable()
    } else if registered_path(app).is_some() {
        launcher.disable()
    } else {
        // 没有注册时只需记下选择：删除不存在的注册项会报错。
        Ok(())
    };
    result.map_err(|e| {
        eprintln!("[autostart] 修改开机自启失败：{e}");
        AppError::new(
            ErrorCode::ConfigFailure,
            &crate::strings::t().errors.autostart,
        )
    })?;
    // 注册已经改好；记录失败只影响之后的自动修复，不算操作失败。
    if let Err(e) = app
        .state::<Config>()
        .update(|s| s.autostart = Some(enabled))
    {
        eprintln!("[autostart] 记录开机自启选择失败：{}", e.message);
    }
    Ok(())
}

/// 启动时按设置中记下的选择检查注册，必要时修复。须在设置加载之后、创建窗口之前调用。
pub fn repair<R: Runtime>(app: &AppHandle<R>) {
    let config = app.state::<Config>();
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let registered = registered_path(app);
    let action = decide(
        config.read(|s| s.autostart),
        registered.as_deref(),
        &exe,
        config.is_first_run(),
        Path::exists,
    );
    let (register, record, ask) = match action {
        Repair::Nothing => return,
        Repair::Register => (true, false, false),
        Repair::Adopt { register } => (register, true, false),
        Repair::Ask => (false, false, true),
    };
    if register {
        eprintln!(
            "[autostart] 开机自启的注册已丢失或指向旧文件，重新注册：{}",
            exe.display()
        );
        if let Err(e) = register_exe(app, &exe) {
            eprintln!("[autostart] 重新注册失败：{e}");
            return;
        }
    }
    let result = config.update(|s| {
        if record {
            s.autostart = Some(true);
        }
        if ask {
            // 旧版本升级上来、注册已被安装包删掉：无法知道之前是否开着，启动时打开窗口询问。
            s.autostart_prompt = true;
        }
    });
    if let Err(e) = result {
        eprintln!("[autostart] 保存设置失败：{}", e.message);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Repair {
    Nothing,
    /// 重新注册为当前程序。
    Register,
    /// 设置中还没有记录，但当前程序（或同目录的旧版本）已注册：记为已开启，必要时改为当前程序。
    Adopt {
        register: bool,
    },
    /// 设置中没有记录，也没有注册：询问用户。
    Ask,
}

/// `wanted`：设置中记下的选择；`registered`：Run 项指向的程序。
/// 只接管当前程序、同目录的程序（便携版换新文件）或已不存在的程序：
/// 另一份仍然存在的程序（如另装的一份）注册的自启不去改动。
fn decide(
    wanted: Option<bool>,
    registered: Option<&Path>,
    exe: &Path,
    first_run: bool,
    exists: impl Fn(&Path) -> bool,
) -> Repair {
    let ours = |p: &Path| same_path(p, exe);
    let replaceable = |p: &Path| {
        ours(p)
            || p.parent()
                .zip(exe.parent())
                .is_some_and(|(a, b)| same_path(a, b))
            || !exists(p)
    };
    match (wanted, registered) {
        (Some(false), _) => Repair::Nothing,
        (Some(true), None) => Repair::Register,
        (Some(true), Some(p)) if !ours(p) && replaceable(p) => Repair::Register,
        (Some(true), Some(_)) => Repair::Nothing,
        (None, Some(p)) if replaceable(p) => Repair::Adopt { register: !ours(p) },
        (None, Some(_)) => Repair::Nothing,
        // 首次运行时在快速入门中选择。
        (None, None) if first_run => Repair::Nothing,
        (None, None) => Repair::Ask,
    }
}

/// Windows 路径不区分大小写。
fn same_path(a: &Path, b: &Path) -> bool {
    a.as_os_str().to_string_lossy().to_lowercase() == b.as_os_str().to_string_lossy().to_lowercase()
}

/// 从 Run 项的命令行中取出程序路径：带引号时取引号内，否则取到 `.exe` 为止
/// （auto-launch 写入时不加引号，路径本身可能含空格）。
fn command_path(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    let path = if let Some(rest) = command.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        // 只把 ASCII 转小写：完整的 `to_lowercase` 会改变部分字符（如 `İ`）的字节长度，位置对不上原字符串。
        match command.to_ascii_lowercase().find(".exe") {
            Some(end) => &command[..end + 4],
            None => command,
        }
    };
    (!path.is_empty()).then(|| PathBuf::from(path))
}

/// 注册项的名称，与 auto-launch 一致（产品名）。
fn value_name<R: Runtime>(app: &AppHandle<R>) -> HSTRING {
    HSTRING::from(app.package_info().name.as_str())
}

/// Run 项中本程序的注册指向的程序；没有注册时为 `None`。
fn registered_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let name = value_name(app);
    let mut size = 0u32;
    // SAFETY: 第一次只取所需字节数，第二次按该大小提供缓冲区。
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            &name,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&mut size),
        )
    }
    .ok()
    .ok()?;
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            &name,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    }
    .ok()
    .ok()?;
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    command_path(&String::from_utf16_lossy(&buffer[..len]))
}

/// 直接写 Run 项，格式与 auto-launch 相同。不经过插件的 `enable`：它会同时把任务管理器中的
/// “启动应用”状态改为已启用，用户在任务管理器里禁用过的会被打开。
fn register_exe<R: Runtime>(app: &AppHandle<R>, exe: &Path) -> windows_core::Result<()> {
    let value: Vec<u16> = format!("{} ", exe.display())
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: value 以 0 结尾，长度按字节传入。
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            &value_name(app),
            REG_SZ.0,
            Some(value.as_ptr().cast()),
            (value.len() * 2) as u32,
        )
    }
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Users\a\AppData\Local\更优雅的音量控制器\win11-volume-mixer.exe";

    fn run(wanted: Option<bool>, registered: Option<&str>, first_run: bool) -> Repair {
        decide(
            wanted,
            registered.map(Path::new),
            Path::new(EXE),
            first_run,
            |p| !p.to_string_lossy().contains("已删除"),
        )
    }

    #[test]
    fn 从运行项中取出程序路径() {
        assert_eq!(
            command_path(&format!("{EXE} ")),
            Some(PathBuf::from(EXE)),
            "auto-launch 写入时不加引号，末尾有空格"
        );
        assert_eq!(
            command_path(r#""C:\Program Files\x\app.EXE" --flag"#),
            Some(PathBuf::from(r"C:\Program Files\x\app.EXE"))
        );
        assert_eq!(
            command_path(r"D:\tools\app.exe --minimized"),
            Some(PathBuf::from(r"D:\tools\app.exe"))
        );
        assert_eq!(command_path("  "), None);
        assert_eq!(
            command_path(r"C:\Users\İsmail\app.EXE "),
            Some(PathBuf::from(r"C:\Users\İsmail\app.EXE")),
            "İ 转小写后字节数会变"
        );
    }

    #[test]
    fn 覆盖安装后注册被删时重新注册() {
        assert_eq!(run(Some(true), None, false), Repair::Register);
        assert_eq!(run(Some(true), Some(EXE), false), Repair::Nothing);
        assert_eq!(
            run(Some(true), Some(&EXE.to_uppercase()), false),
            Repair::Nothing,
            "路径不区分大小写"
        );
    }

    #[test]
    fn 便携版换新文件后改为指向当前程序() {
        let old = r"C:\Users\a\AppData\Local\更优雅的音量控制器\win11-volume-mixer_0.3.0_x64_portable.exe";
        assert_eq!(run(Some(true), Some(old), false), Repair::Register);
        assert_eq!(
            run(None, Some(old), false),
            Repair::Adopt { register: true }
        );
        assert_eq!(
            run(None, Some(r"E:\已删除\app.exe"), false),
            Repair::Adopt { register: true }
        );
    }

    #[test]
    fn 不改动另一份程序的注册() {
        let other = r"D:\其他位置\win11-volume-mixer.exe";
        assert_eq!(run(Some(true), Some(other), false), Repair::Nothing);
        assert_eq!(run(None, Some(other), false), Repair::Nothing);
    }

    #[test]
    fn 用户关闭过的不重新开启() {
        assert_eq!(run(Some(false), None, false), Repair::Nothing);
        assert_eq!(run(Some(false), Some(EXE), false), Repair::Nothing);
    }

    #[test]
    fn 旧版设置没有记录时() {
        assert_eq!(
            run(None, Some(EXE), false),
            Repair::Adopt { register: false }
        );
        assert_eq!(
            run(None, None, false),
            Repair::Ask,
            "注册可能被安装包删掉了，询问一次"
        );
        assert_eq!(
            run(None, None, true),
            Repair::Nothing,
            "首次运行时在快速入门中选择"
        );
    }
}
