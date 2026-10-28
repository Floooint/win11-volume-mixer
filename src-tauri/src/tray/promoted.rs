//! 托盘图标是否已放到任务栏上（不在“隐藏的图标”里），快速入门的第一步据此打勾。
//!
//! Windows 11 把每个托盘图标的设置记在 `HKCU\Control Panel\NotifyIconSettings\<编号>` 中：
//! `ExecutablePath` 为程序路径，`IsPromoted` 为 1 时显示在任务栏上，用户拖动图标后资源管理器
//! 随即更新。这不是公开的接口，旧版本 Windows 没有这个位置。只读取，不修改。

use std::path::Path;

use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, REG_ROUTINE_FLAGS, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows_core::{HSTRING, PCWSTR, PWSTR, w};

const KEY: PCWSTR = w!(r"Control Panel\NotifyIconSettings");

/// 本程序的托盘图标是否在任务栏上；找不到记录（旧版本 Windows，或图标还没登记）时为 `None`。
pub fn is_promoted() -> Option<bool> {
    let exe = std::env::current_exe().ok()?;
    let mut key = HKEY::default();
    // SAFETY: 打开成功后在返回前关闭。
    unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, KEY, None, KEY_READ, &mut key) }
        .ok()
        .ok()?;
    let result = find(key, &exe);
    // SAFETY: key 由上面打开。
    let _ = unsafe { RegCloseKey(key) };
    result
}

fn find(key: HKEY, exe: &Path) -> Option<bool> {
    let exe = exe.to_string_lossy();
    let mut name = [0u16; 256];
    for index in 0.. {
        let mut len = name.len() as u32;
        // SAFETY: 缓冲区和长度对应；没有更多子项时返回错误，结束循环。
        let status = unsafe {
            RegEnumKeyExW(
                key,
                index,
                Some(PWSTR(name.as_mut_ptr())),
                &mut len,
                None,
                None,
                None,
                None,
            )
        };
        if status.is_err() {
            return None;
        }
        let sub = HSTRING::from_wide(&name[..len as usize]);
        let Some(path) = read_string(key, &sub, w!("ExecutablePath")) else {
            continue;
        };
        if same_exe(&path, &exe) {
            // 没有 IsPromoted 表示还在隐藏的图标里。
            return Some(read_dword(key, &sub, w!("IsPromoted")) == Some(1));
        }
    }
    None
}

/// 记录中的路径可能以已知文件夹的 GUID 开头（如 `{6D809377-…}\App\程序.exe` 表示 Program Files），
/// 这时只比较 GUID 之后的部分。Windows 路径不区分大小写。
fn same_exe(recorded: &str, exe: &str) -> bool {
    let recorded = recorded.to_lowercase();
    let exe = exe.to_lowercase();
    match recorded
        .strip_prefix('{')
        .and_then(|rest| rest.split_once('}'))
    {
        Some((_, tail)) => !tail.is_empty() && exe.ends_with(tail),
        None => recorded == exe,
    }
}

fn read_string(key: HKEY, sub: &HSTRING, value: PCWSTR) -> Option<String> {
    let mut size = 0u32;
    // SAFETY: 第一次只取所需字节数，第二次按该大小提供缓冲区。
    unsafe { get(key, sub, value, RRF_RT_REG_SZ, None, &mut size) }?;
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    unsafe {
        get(
            key,
            sub,
            value,
            RRF_RT_REG_SZ,
            Some(buffer.as_mut_ptr().cast()),
            &mut size,
        )
    }?;
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..len]))
}

fn read_dword(key: HKEY, sub: &HSTRING, value: PCWSTR) -> Option<u32> {
    let mut data = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: 缓冲区为一个 u32，大小与 size 一致。
    unsafe {
        get(
            key,
            sub,
            value,
            RRF_RT_REG_DWORD,
            Some((&raw mut data).cast()),
            &mut size,
        )
    }?;
    Some(data)
}

/// # Safety
/// `data` 为 `None`，或指向至少 `*size` 字节的可写缓冲区。
unsafe fn get(
    key: HKEY,
    sub: &HSTRING,
    value: PCWSTR,
    flags: REG_ROUTINE_FLAGS,
    data: Option<*mut core::ffi::c_void>,
    size: &mut u32,
) -> Option<()> {
    unsafe { RegGetValueW(key, sub, value, flags, None, data, Some(size)) }
        .ok()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::same_exe;

    #[test]
    fn 按程序路径找到托盘图标记录() {
        let exe = r"E:\App\更优雅的音量控制器\win11-volume-mixer.exe";
        assert!(same_exe(
            r"e:\app\更优雅的音量控制器\WIN11-VOLUME-MIXER.EXE",
            exe
        ));
        assert!(!same_exe(r"E:\Other\win11-volume-mixer.exe", exe));
        assert!(same_exe(
            r"{6D809377-6AF0-444B-8957-A3773F02200E}\更优雅的音量控制器\win11-volume-mixer.exe",
            r"C:\Program Files\更优雅的音量控制器\win11-volume-mixer.exe",
        ));
        assert!(!same_exe("{6D809377-6AF0-444B-8957-A3773F02200E}", exe));
    }
}
