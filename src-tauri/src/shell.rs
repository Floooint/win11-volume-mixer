//! 调用资源管理器：打开文件所在的文件夹并选中该文件（不打开文件本身）、打开网址或文件夹。

use std::path::Path;

use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows::Win32::UI::Shell::{
    ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows_core::{HSTRING, PCWSTR, w};

use crate::error::{AppError, AppResult, ErrorCode};

/// 打开 `path` 所在的文件夹并选中它。路径必须是存在的绝对路径。
/// 在单独的线程上执行：Shell 接口需要 STA 线程，而且可能等待资源管理器响应。
pub fn reveal_in_folder(path: &str) -> AppResult<()> {
    let path = Path::new(path);
    if !path.is_absolute() || !path.exists() {
        return Err(AppError::new(
            ErrorCode::ShellFailure,
            &crate::strings::t().errors.file_not_found,
        ));
    }
    let path = HSTRING::from(path.as_os_str());
    std::thread::Builder::new()
        .name("reveal".into())
        .spawn(move || {
            // SAFETY: 本线程独占使用 COM，结束前配对调用 CoUninitialize；
            // pidl 由 ILCreateFromPathW 分配，用完后 ILFree 释放。
            unsafe {
                let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let pidl = ILCreateFromPathW(&path);
                if pidl.is_null() {
                    eprintln!("[shell] 无法解析路径");
                } else {
                    if let Err(e) = SHOpenFolderAndSelectItems(pidl, None, 0) {
                        eprintln!("[shell] 打开文件夹失败：{e}");
                    }
                    ILFree(Some(pidl));
                }
                if initialized {
                    CoUninitialize();
                }
            }
        })
        .map(|_| ())
        .map_err(|_| {
            AppError::new(
                ErrorCode::ShellFailure,
                &crate::strings::t().errors.cannot_open_folder,
            )
        })
}

/// 用默认浏览器打开网址（“关于”中的链接）。只接受 http / https，防止借此运行本地程序。
pub fn open_url(url: &str) -> AppResult<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(AppError::new(
            ErrorCode::ShellFailure,
            &crate::strings::t().errors.unsupported_link,
        ));
    }
    shell_open(HSTRING::from(url), None)
}

/// 可以打开的系统设置。前两项与任务栏音量图标右键菜单中的相同。
#[derive(Debug, Clone, Copy, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SystemSettingsPage {
    /// Windows 设置：系统 › 声音 › 音量合成器。
    VolumeMixer,
    /// Windows 设置：系统 › 声音。
    Sound,
    /// 控制面板中的“声音”对话框（播放、录制、声音、通信），即 Windows 设置里的“更多声音设置”。
    SoundControlPanel,
    /// Windows 设置：个性化 › 任务栏，其中“其他系统托盘图标”可以把本程序的图标放到任务栏上（快速入门）。
    Taskbar,
}

/// 打开指定的系统声音设置。只开放固定的几个地址，前端不能传入任意地址或命令。
pub fn open_system_settings(page: SystemSettingsPage) -> AppResult<()> {
    match page {
        SystemSettingsPage::VolumeMixer => {
            shell_open(HSTRING::from("ms-settings:apps-volume"), None)
        }
        SystemSettingsPage::Sound => shell_open(HSTRING::from("ms-settings:sound"), None),
        SystemSettingsPage::SoundControlPanel => shell_open(
            HSTRING::from("control.exe"),
            Some(HSTRING::from("mmsys.cpl")),
        ),
        SystemSettingsPage::Taskbar => shell_open(HSTRING::from("ms-settings:taskbar"), None),
    }
}

/// 用资源管理器打开文件夹。
pub fn open_folder(path: &Path) -> AppResult<()> {
    if !path.is_dir() {
        return Err(AppError::new(
            ErrorCode::ShellFailure,
            &crate::strings::t().errors.folder_not_found,
        ));
    }
    shell_open(HSTRING::from(path.as_os_str()), None)
}

/// `ShellExecuteW("open")`，在单独的 STA 线程上执行（原因同 `reveal_in_folder`）。
/// `params` 为命令行参数（打开程序时使用），打开网址、文件夹时为 `None`。
fn shell_open(target: HSTRING, params: Option<HSTRING>) -> AppResult<()> {
    std::thread::Builder::new()
        .name("shell-open".into())
        .spawn(move || {
            // SAFETY: 本线程独占使用 COM，结束前配对调用 CoUninitialize。
            unsafe {
                let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let params = params
                    .as_ref()
                    .map_or(PCWSTR::null(), |p| PCWSTR(p.as_ptr()));
                let result = ShellExecuteW(None, w!("open"), &target, params, None, SW_SHOWNORMAL);
                // 返回值不大于 32 表示失败。
                if result.0 as usize <= 32 {
                    eprintln!("[shell] 打开失败：{}", result.0 as usize);
                }
                if initialized {
                    CoUninitialize();
                }
            }
        })
        .map(|_| ())
        .map_err(|_| {
            AppError::new(
                ErrorCode::ShellFailure,
                &crate::strings::t().errors.cannot_open,
            )
        })
}
