//! 从会话推断所属应用：AppId、显示名称与图标来源。
//! 普通程序以小写的 exe 完整路径为 AppId，UWP 应用以包家族名，系统声音固定为 `system`；
//! 读不到路径的受保护进程用 `pid:<PID>`，名称依次回退到会话显示名、进程快照中的 exe 名。

use std::ffi::c_void;
use std::path::Path;

use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HANDLE, S_OK};
use windows::Win32::Media::Audio::IAudioSessionControl2;
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows::Win32::Storage::Packaging::Appx::{GetApplicationUserModelId, GetPackageFamilyName};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_core::{HSTRING, PCWSTR, PWSTR};

use super::take_pwstr;

/// 系统声音的 AppId。
pub const SYSTEM_APP_ID: &str = "system";

#[derive(Debug, Clone)]
pub struct AppInfo {
    pub app_id: String,
    pub name: String,
    /// Shell 解析名（exe 路径或 `shell:AppsFolder\<AUMID>`），由 `icon` 模块提取图标。
    pub icon: Option<String>,
    /// 进程的 exe 文件名，如 `chrome.exe`。
    pub process_name: Option<String>,
    /// exe 完整路径。打不开进程时为 `None`。
    pub exe_path: Option<String>,
}

pub fn resolve(control: &IAudioSessionControl2) -> AppInfo {
    if is_system_sounds(control) {
        return AppInfo {
            app_id: SYSTEM_APP_ID.into(),
            name: crate::strings::t().names.system_sounds.clone(),
            icon: system_sounds_icon(),
            process_name: None,
            exe_path: None,
        };
    }

    let pid = unsafe { control.GetProcessId() }.unwrap_or(0);
    let display_name = unsafe { control.GetDisplayName() }
        .map(|p| unsafe { take_pwstr(p) })
        .ok()
        // “@%SystemRoot%\...” 形式的资源引用暂不解析
        .filter(|name| !name.is_empty() && !name.starts_with('@'));

    from_process(pid, display_name)
}

pub fn is_system_sounds(control: &IAudioSessionControl2) -> bool {
    (unsafe { control.IsSystemSoundsSession() }) == S_OK
}

/// 进程所属应用的 AppId，规则与 `from_process` 相同：打包应用为包系列名，否则为小写的 exe 路径，
/// 打不开进程时按 PID。
pub fn app_id_of(pid: u32) -> String {
    let unknown = || format!("pid:{pid}");
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) })
    else {
        return unknown();
    };
    let path = image_path(process);
    let family_name = package_family_name(process);
    let _ = unsafe { CloseHandle(process) };
    match path {
        Some(path) => family_name.unwrap_or_else(|| path.to_lowercase()),
        None => unknown(),
    }
}

fn from_process(pid: u32, display_name: Option<String>) -> AppInfo {
    // 打不开进程时（受保护进程，如带反作弊的游戏）按 PID 区分，名称依次回退为
    // 会话显示名、进程快照中的 exe 名、“未知应用”。
    let unknown = || {
        let exe = snapshot_exe_name(pid);
        AppInfo {
            app_id: format!("pid:{pid}"),
            name: display_name
                .clone()
                .or_else(|| exe.as_deref().map(file_stem))
                .unwrap_or_else(|| {
                    crate::strings::fmt(&crate::strings::t().names.unknown_app, &[("pid", &pid)])
                }),
            icon: None,
            process_name: exe,
            exe_path: None,
        }
    };

    // 管理员权限进程等情况下会失败，按 PID 回退。
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) })
    else {
        return unknown();
    };
    let path = image_path(process);
    let family_name = package_family_name(process);
    let aumid = app_user_model_id(process);
    let _ = unsafe { CloseHandle(process) };

    let Some(path) = path else {
        return unknown();
    };
    let name = file_description(&path)
        .or_else(|| display_name.clone())
        .unwrap_or_else(|| file_stem(&path));
    let app_id = family_name.unwrap_or_else(|| path.to_lowercase());
    // 打包应用的 exe 往往没有图标或只是通用图标，改用开始菜单中的应用磁贴图标。
    let icon = Some(aumid.map_or_else(|| path.clone(), |id| format!(r"shell:AppsFolder\{id}")));
    let process_name = Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned());

    AppInfo {
        app_id,
        name,
        icon,
        process_name,
        exe_path: Some(path),
    }
}

fn image_path(process: HANDLE) -> Option<String> {
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
    }
    .ok()?;
    Some(String::from_utf16_lossy(&buf[..len as usize]))
}

/// 从进程快照中读取 exe 文件名。不需要打开进程，因此对受保护进程也有效，但只有文件名没有路径。
fn snapshot_exe_name(pid: u32) -> Option<String> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }.ok()?;
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found = None;
    let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok();
    while ok {
        if entry.th32ProcessID == pid {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            found = Some(String::from_utf16_lossy(&entry.szExeFile[..len]));
            break;
        }
        ok = unsafe { Process32NextW(snapshot, &mut entry) }.is_ok();
    }
    let _ = unsafe { CloseHandle(snapshot) };
    found.filter(|name| !name.is_empty())
}

/// 所有进程的父进程（进程 → 父进程），增幅器据此判断录一个进程的进程树时会带上哪些进程。
/// 父进程退出后 PID 可能被复用，结果只作参考（见 `boost::ancestors` 的环路保护）。
pub fn parent_pids() -> std::collections::HashMap<u32, u32> {
    let mut parents = std::collections::HashMap::new();
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return parents;
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok();
    while ok {
        parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
        ok = unsafe { Process32NextW(snapshot, &mut entry) }.is_ok();
    }
    let _ = unsafe { CloseHandle(snapshot) };
    parents
}

/// 仅打包（UWP / MSIX）应用有包家族名。
fn package_family_name(process: HANDLE) -> Option<String> {
    let mut buf = [0u16; 256];
    let mut len = buf.len() as u32;
    let result = unsafe { GetPackageFamilyName(process, &mut len, Some(PWSTR(buf.as_mut_ptr()))) };
    if result != ERROR_SUCCESS || len == 0 {
        return None;
    }
    // len 包含结尾的 0
    Some(String::from_utf16_lossy(&buf[..len as usize - 1]))
}

/// 打包应用的 AppUserModelID，例如 `Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic`。
fn app_user_model_id(process: HANDLE) -> Option<String> {
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    let result =
        unsafe { GetApplicationUserModelId(process, &mut len, Some(PWSTR(buf.as_mut_ptr()))) };
    if result != ERROR_SUCCESS || len == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..len as usize - 1]))
}

/// 系统声音没有进程路径，借用音量合成器（SndVol.exe）的扬声器图标。
fn system_sounds_icon() -> Option<String> {
    let root = std::env::var("SystemRoot").ok()?;
    Some(format!(r"{root}\System32\SndVol.exe"))
}

/// 读取 exe 版本信息中的 FileDescription，例如“Google Chrome”。
fn file_description(path: &str) -> Option<String> {
    let path = HSTRING::from(path);
    let size = unsafe { GetFileVersionInfoSizeW(&path, None) };
    if size == 0 {
        return None;
    }
    let mut data = vec![0u8; size as usize];
    unsafe { GetFileVersionInfoW(&path, None, size, data.as_mut_ptr() as *mut c_void) }.ok()?;

    let block = data.as_ptr() as *const c_void;
    let translation = query_value(block, "\\VarFileInfo\\Translation")
        .filter(|(_, len)| *len >= 4)
        .map(|(ptr, _)| unsafe { *(ptr as *const [u16; 2]) });

    // 优先使用文件声明的语言，其次回退到英语（美国）/ Unicode。
    let mut candidates = Vec::new();
    if let Some([lang, codepage]) = translation {
        candidates.push(format!("{lang:04x}{codepage:04x}"));
    }
    candidates.push("040904b0".into());

    candidates.iter().find_map(|code| {
        let (ptr, len) = query_value(block, &format!("\\StringFileInfo\\{code}\\FileDescription"))?;
        let chars = unsafe { std::slice::from_raw_parts(ptr as *const u16, len as usize) };
        let text = String::from_utf16_lossy(chars);
        let text = text.trim_end_matches('\0').trim();
        (!text.is_empty()).then(|| text.to_string())
    })
}

fn query_value(block: *const c_void, sub_block: &str) -> Option<(*mut c_void, u32)> {
    let sub_block = HSTRING::from(sub_block);
    let mut ptr = std::ptr::null_mut();
    let mut len = 0u32;
    let found = unsafe { VerQueryValueW(block, PCWSTR(sub_block.as_ptr()), &mut ptr, &mut len) };
    (found.as_bool() && !ptr.is_null()).then_some((ptr, len))
}

fn file_stem(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 进程快照能读到当前进程的_exe_名() {
        let name = snapshot_exe_name(std::process::id()).expect("找不到当前进程");
        assert!(name.to_lowercase().ends_with(".exe"), "{name}");
    }

    #[test]
    fn 打不开的进程回退为_exe_名() {
        // PID 4 是 System 进程，普通权限下无法查询路径，但进程快照中有名称。
        let info = from_process(4, None);
        assert_eq!(info.app_id, "pid:4");
        assert_eq!(info.name, "System");
        assert_eq!(info.icon, None);
        assert_eq!(info.process_name.as_deref(), Some("System"));
    }

    #[test]
    fn 不存在的进程显示为未知应用() {
        // PID 总是 4 的倍数，奇数 PID 不会存在。
        let info = from_process(7, None);
        assert_eq!(info.name, "未知应用（PID 7）");
    }
}
