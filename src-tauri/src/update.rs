//! 新版本检测：读取 GitHub 发布页的最新版本号，与当前版本比较。只提示，不下载、不安装。
//!
//! 这是本程序唯一联网的地方：向 `github.com` 发一次只取响应头的请求，不带任何用户信息。
//! 设置项 `updateCheck` 开启（默认）时每 30 天自动检测一次，连不上就跳过，一天后再试；
//! 设置页“关于”中可随时手动检测。结果（检测时间、最新版本号）记在设置文件中。

use std::ffi::c_void;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use windows::Win32::Networking::WinHttp::{
    INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_DISABLE_REDIRECTS,
    WINHTTP_FLAG_SECURE, WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_QUERY_FLAG_NUMBER,
    WINHTTP_QUERY_LOCATION, WINHTTP_QUERY_STATUS_CODE, WinHttpCloseHandle, WinHttpConnect,
    WinHttpOpen, WinHttpOpenRequest, WinHttpQueryHeaders, WinHttpReceiveResponse,
    WinHttpSendRequest, WinHttpSetOption, WinHttpSetTimeouts,
};
use windows_core::{HSTRING, PCWSTR, w};

use crate::config::Config;
use crate::error::{AppError, AppResult, ErrorCode};

/// 自动检测的间隔。
const INTERVAL: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// 自动检测失败后，隔多久再试。
const RETRY: Duration = Duration::from_secs(24 * 60 * 60);
/// 启动后多久做第一次判断，之后每隔多久判断一次是否到期（程序可能连续运行很多天）。
const FIRST_DELAY: Duration = Duration::from_secs(60);
const POLL: Duration = Duration::from_secs(6 * 60 * 60);
/// 连接、发送、接收各自的超时（毫秒）。
const TIMEOUT_MS: i32 = 10_000;
/// 跳转地址的长度上限（UTF-16 单位），超过即放弃。
const MAX_LOCATION: usize = 1024;

/// 新版本检测的状态，供设置页显示。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// 当前版本。
    pub current: String,
    /// 上次检测到的最新版本；还没成功检测过时为 `None`。
    pub latest: Option<String>,
    /// 最新版本比当前版本新。
    pub available: bool,
    /// 上次成功检测的时间（自 1970 年起的毫秒数）。
    pub last_check: Option<f64>,
}

pub fn status(app: &AppHandle) -> UpdateStatus {
    let current = app.package_info().version.to_string();
    let (latest, last_check) = app
        .state::<Config>()
        .read(|s| (s.update_latest.clone(), s.update_last_check));
    let available = latest.as_deref().is_some_and(|l| is_newer(l, &current));
    UpdateStatus {
        current,
        latest,
        available,
        last_check,
    }
}

/// 启动后台线程：到期时自动检测。
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_DELAY);
        let mut failed_at: Option<Instant> = None;
        loop {
            let (enabled, last_check) = app
                .state::<Config>()
                .read(|s| (s.update_check, s.update_last_check));
            let retry_ok = failed_at.is_none_or(|t| t.elapsed() >= RETRY);
            if enabled && retry_ok && is_due(last_check, now_ms()) {
                // 失败时不提示：多半是连不上 GitHub。
                failed_at = check(&app).is_err().then(Instant::now);
            }
            std::thread::sleep(POLL);
        }
    });
}

/// 检测一次并记下结果。会阻塞（最长约半分钟），不要在主线程调用。
pub fn check(app: &AppHandle) -> AppResult<UpdateStatus> {
    let failed = || {
        AppError::new(
            ErrorCode::NetworkFailure,
            &crate::strings::t().errors.update_check,
        )
    };
    let latest = fetch_latest().ok_or_else(failed)?;
    app.state::<Config>().update(|s| {
        s.update_latest = Some(latest);
        s.update_last_check = Some(now_ms());
    })?;
    // 两个窗口据此重新读取设置和检测状态。
    if let Err(e) = crate::events::SettingsChangedEvent.emit(app) {
        eprintln!("[update] 推送设置变化失败：{e}");
    }
    Ok(status(app))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

/// 是否到了自动检测的时间：从没检测过，或距上次已满 30 天。系统时间被调到上次检测之前时也算到期。
fn is_due(last_check: Option<f64>, now: f64) -> bool {
    last_check.is_none_or(|last| now < last || now - last >= INTERVAL.as_millis() as f64)
}

/// 把 `v0.6.0`、`0.6.0-beta.1` 这样的版本号解析为数字（预发布后缀忽略）；不是版本号时为 `None`。
fn parse_version(text: &str) -> Option<Vec<u32>> {
    let text = text.trim().trim_start_matches(['v', 'V']);
    let core = text.split(['-', '+']).next()?;
    let parts: Option<Vec<u32>> = core.split('.').map(|p| p.parse().ok()).collect();
    parts.filter(|p| !p.is_empty() && p.len() <= 4)
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(mut latest), Some(mut current)) => {
            let len = latest.len().max(current.len());
            latest.resize(len, 0);
            current.resize(len, 0);
            latest > current
        }
        _ => false,
    }
}

/// 从“最新版本”页跳转到的地址（`…/releases/tag/v0.6.0`）中取出版本号，写成 `0.6.0` 的形式。
fn latest_from_location(location: &str) -> Option<String> {
    let (_, tag) = location.split_once("/releases/tag/")?;
    let tag = tag.split(['?', '#', '/']).next()?;
    let version = parse_version(tag)?;
    Some(
        version
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join("."),
    )
}

/// 读取仓库（`Cargo.toml` 的 `repository`）最新发布的版本号。
///
/// 请求发布页的 `releases/latest`，它会跳转到最新版本的页面，版本号就在跳转地址里，不必读取正文。
/// 不用 `api.github.com`：它按 IP 限制次数（每小时 60 次），共用出口（代理、公司网络）时经常超限。
fn fetch_latest() -> Option<String> {
    let repo = env!("CARGO_PKG_REPOSITORY").strip_prefix("https://github.com/")?;
    let path = format!("/{}/releases/latest", repo.trim_end_matches('/'));
    let location = redirect_location(w!("github.com"), &path)
        .inspect_err(|e| eprintln!("[update] 检测失败：{e}"))
        .ok()??;
    latest_from_location(&location)
}

/// 关闭时自动释放的 WinHTTP 句柄。
struct Handle(*mut c_void);

impl Handle {
    fn new(handle: *mut c_void) -> windows_core::Result<Self> {
        if handle.is_null() {
            Err(windows_core::Error::from_thread())
        } else {
            Ok(Self(handle))
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: 句柄由 WinHTTP 返回且非空，只在这里关闭一次。
        let _ = unsafe { WinHttpCloseHandle(self.0) };
    }
}

/// 发一次 HTTPS 请求（只取响应头），返回它要跳转到的地址；不是跳转时返回 `Ok(None)`。
/// 使用系统的代理设置。
fn redirect_location(host: PCWSTR, path: &str) -> windows_core::Result<Option<String>> {
    // SAFETY: 传入的字符串和缓冲区在调用期间有效；各句柄由 `Handle` 关闭，请求先于连接、会话释放。
    unsafe {
        // 用通用的名称，不带版本号和任何用户信息。
        let session = Handle::new(WinHttpOpen(
            w!("update-check"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        ))?;
        WinHttpSetTimeouts(session.0, TIMEOUT_MS, TIMEOUT_MS, TIMEOUT_MS, TIMEOUT_MS)?;
        let connect = Handle::new(WinHttpConnect(
            session.0,
            host,
            INTERNET_DEFAULT_HTTPS_PORT,
            0,
        ))?;
        let request = Handle::new(WinHttpOpenRequest(
            connect.0,
            w!("HEAD"),
            &HSTRING::from(path),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        // 不自动跟随跳转：要的就是跳转地址。
        WinHttpSetOption(
            Some(request.0),
            WINHTTP_OPTION_DISABLE_FEATURE,
            Some(&WINHTTP_DISABLE_REDIRECTS.to_ne_bytes()),
        )?;
        WinHttpSendRequest(request.0, None, None, 0, 0, 0)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut())?;

        let mut status = 0u32;
        let mut size = size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut status as *mut u32 as *mut c_void),
            &mut size,
            std::ptr::null_mut(),
        )?;
        if !(300..400).contains(&status) {
            eprintln!("[update] 服务器返回 {status}");
            return Ok(None);
        }

        let mut location = [0u16; MAX_LOCATION];
        // 长度以字节计；返回时为写入的字节数（不含结尾的 0）。地址放不下时调用失败。
        let mut size = size_of_val(&location) as u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_LOCATION,
            PCWSTR::null(),
            Some(location.as_mut_ptr() as *mut c_void),
            &mut size,
            std::ptr::null_mut(),
        )?;
        let len = (size as usize / size_of::<u16>()).min(location.len());
        Ok(Some(String::from_utf16_lossy(&location[..len])))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 比较版本号() {
        assert!(is_newer("0.6.0", "0.5.0"));
        assert!(is_newer("v0.10.0", "0.9.9"), "按数字比较，不按字符串");
        assert!(is_newer("1.0", "0.9.9"));
        assert!(!is_newer("0.5.0", "0.5.0"));
        assert!(!is_newer("0.5", "0.5.0"), "缺的一段按 0");
        assert!(!is_newer("0.4.9", "0.5.0"));
        assert!(!is_newer("nightly", "0.5.0"), "不是版本号时不提示");
    }

    #[test]
    fn 从跳转地址中取出版本号() {
        let at = |tag: &str| format!("https://github.com/o/r/releases/tag/{tag}");
        assert_eq!(
            latest_from_location(&at("v0.6.0")).as_deref(),
            Some("0.6.0")
        );
        assert_eq!(
            latest_from_location(&at("v1.2.3-beta.1?x=1")).as_deref(),
            Some("1.2.3")
        );
        assert_eq!(
            latest_from_location(&at("nightly")),
            None,
            "不是版本号的不保存"
        );
        assert_eq!(
            latest_from_location("https://github.com/o/r/releases"),
            None,
            "还没有发布过版本时跳转到列表页"
        );
        assert_eq!(latest_from_location("https://github.com/login"), None);
    }

    #[test]
    fn 每三十天检测一次() {
        let day = 24.0 * 60.0 * 60.0 * 1000.0;
        assert!(is_due(None, 1000.0), "从没检测过");
        assert!(!is_due(Some(0.0), 29.0 * day));
        assert!(is_due(Some(0.0), 30.0 * day));
        assert!(is_due(Some(10.0 * day), 5.0 * day), "系统时间被调回去");
    }
}
