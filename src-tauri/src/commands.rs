//! Tauri 命令。只负责参数校验和转发，所有音频操作在音频线程上执行。

use tauri::{Manager, State};
use tauri_specta::Event;

use crate::audio::{AudioService, AudioSnapshot, Command, FadeTime, OutputRole};
use crate::config::{Config, Settings};
use crate::debug_virtual::{Virtual, is_virtual};
use crate::error::AppResult;
use crate::feedback::Feedback;

/// 获取完整状态。窗口创建后调用一次，之后依靠事件增量更新。
#[tauri::command]
#[specta::specta]
pub async fn get_snapshot(
    audio: State<'_, AudioService>,
    debug: State<'_, Virtual>,
) -> AppResult<AudioSnapshot> {
    let snapshot = audio.request(Command::Snapshot).await?;
    Ok(debug.decorate(snapshot))
}

/// Windows 音频服务是否在运行。主面板没有输出设备时据此区分“没有设备”和“音频服务未运行”。
#[tauri::command]
#[specta::specta]
pub fn audio_service_running() -> bool {
    crate::audio::service_running()
}

/// 音量、静音命令的 `fade`：这次修改可以渐变（点击音量条、输入数字、静音），不能渐变的是拖动、滚轮、方向键。
/// 开着“音量渐变”时换成渐变时长。
fn fade_time(config: &Config, fade: bool) -> FadeTime {
    if fade {
        config.read(|s| s.fade_time())
    } else {
        None
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_master_volume(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    volume: f32,
    fade: bool,
) -> AppResult<()> {
    let volume = clamp(volume);
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetMasterVolume(volume, fade, reply))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_master_mute(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    muted: bool,
    fade: bool,
) -> AppResult<()> {
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetMasterMute(muted, fade, reply))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_app_volume(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    app_id: String,
    volume: f32,
    fade: bool,
) -> AppResult<()> {
    if is_virtual(&app_id) {
        return Ok(());
    }
    let volume = clamp(volume);
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetAppVolume(app_id, volume, fade, reply))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_app_mute(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    app_id: String,
    muted: bool,
    fade: bool,
) -> AppResult<()> {
    if is_virtual(&app_id) {
        return Ok(());
    }
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetAppMute(app_id, muted, fade, reply))
        .await
}

/// 切换默认输出设备。播放设备变化后推送 `audio://snapshot`（新设备的完整状态），
/// 只有通话设备变化时推送 `audio://outputs`。
#[tauri::command]
#[specta::specta]
pub async fn set_default_output(
    audio: State<'_, AudioService>,
    device_id: String,
    role: OutputRole,
) -> AppResult<()> {
    if is_virtual(&device_id) {
        return Ok(());
    }
    audio
        .request(|reply| Command::SetDefaultOutput(device_id, role, reply))
        .await
}

/// 前端首次渲染完成。新建的窗口在此之后才显示，避免出现空白窗口。
#[tauri::command]
#[specta::specta]
pub fn window_ready(app: tauri::AppHandle) {
    crate::window::ready(&app);
}

/// 新建窗口内容就绪，报告前端各阶段的时间点，后端输出分段耗时（见 `timing.rs`）。
#[tauri::command]
#[specta::specta]
pub fn report_open_timing(app: tauri::AppHandle, marks: Vec<crate::timing::TimingMark>) {
    crate::window::report_open_timing(&app, &marks);
}

/// 一次系统音量调节结束（松开滑块、滚轮停止）时调用，按设置播放提示音。
#[tauri::command]
#[specta::specta]
pub fn play_volume_feedback(config: State<'_, Config>, feedback: State<'_, Feedback>) {
    if config.get().volume_feedback {
        feedback.play();
    }
}

/// 组音量：`apps` 为组内应用及其在组音量 100% 时的音量，按比例缩放后写入。
#[tauri::command]
#[specta::specta]
pub async fn set_group_volume(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    apps: Vec<(String, f32)>,
    volume: f32,
    fade: bool,
) -> AppResult<()> {
    let volume = clamp(volume);
    let apps = apps
        .into_iter()
        .filter(|(id, _)| !is_virtual(id))
        .map(|(id, v)| (id, clamp(v)))
        .collect();
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetGroupVolume(apps, volume, fade, reply))
        .await
}

/// 本程序自己的应用标识（小写的 exe 路径，规则同 `app_info`）。增幅器“加入应用”的列表据此排除
/// 本程序：本程序的声音不放大（见 `audio/boost.rs`）。
#[tauri::command]
#[specta::specta]
pub fn get_own_app_id() -> Option<String> {
    std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_lowercase())
}

/// 拖动增幅条时调用：只改增益，不写设置文件，松手后前端保存设置。`app_id` 为空时是整体增幅。
/// `boost` 为百分比。
#[tauri::command]
#[specta::specta]
pub async fn set_amp_boost(
    audio: State<'_, AudioService>,
    app_id: Option<String>,
    boost: u32,
) -> AppResult<()> {
    let boost = boost.clamp(
        crate::config::AMP_BOOST_MIN,
        crate::config::AMP_BOOST_MAX_EXTENDED,
    ) as f32
        / 100.0;
    audio
        .request(|reply| Command::SetAmpBoost(app_id, boost, reply))
        .await
}

/// 拖动音量减小条时调用，同 `set_amp_boost`。`app_id` 为空时是整体减小，`percent` 为百分比。
#[tauri::command]
#[specta::specta]
pub async fn set_reduce_percent(
    audio: State<'_, AudioService>,
    app_id: Option<String>,
    percent: u32,
) -> AppResult<()> {
    let range = crate::config::REDUCE_RANGE;
    let ratio = percent.clamp(*range.start(), *range.end()) as f32 / 100.0;
    audio
        .request(|reply| Command::SetReducePercent(app_id, ratio, reply))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_group_mute(
    audio: State<'_, AudioService>,
    config: State<'_, Config>,
    app_ids: Vec<String>,
    muted: bool,
    fade: bool,
) -> AppResult<()> {
    let app_ids = app_ids.into_iter().filter(|id| !is_virtual(id)).collect();
    let fade = fade_time(&config, fade);
    audio
        .request(|reply| Command::SetGroupMute(app_ids, muted, fade, reply))
        .await
}

/// 窗口所在显示器的刷新率（Hz），读取失败时为 `None`。设置页用它显示默认帧率。
#[tauri::command]
#[specta::specta]
pub fn get_refresh_rate(window: tauri::WebviewWindow) -> Option<u32> {
    let monitor = window.current_monitor().ok().flatten();
    crate::animation::display_refresh_rate(
        monitor.as_ref().and_then(|m| m.name()).map(String::as_str),
    )
}

/// 前端内容高度（逻辑像素）变化时调用，面板和窗口随之调整（见 `window::fit_height`）。
/// 返回面板贴着的边，以及窗口高度动画的时长（毫秒，只有面板占满窗口时可能大于 0）。
#[tauri::command]
#[specta::specta]
pub fn fit_window_height(
    window: tauri::WebviewWindow,
    content_height: f64,
) -> crate::window::WindowFit {
    crate::window::fit_height(&window, content_height)
}

#[tauri::command]
#[specta::specta]
pub fn get_settings(config: State<'_, Config>) -> Settings {
    config.get()
}

#[tauri::command]
#[specta::specta]
pub fn get_pin_mode(app: tauri::AppHandle) -> crate::window::PinMode {
    crate::window::pin_mode(&app)
}

/// 切换窗口固定方式（标题栏图钉按钮）。
#[tauri::command]
#[specta::specta]
pub fn set_pin_mode(app: tauri::AppHandle, mode: crate::window::PinMode) {
    // 设置窗口中隐藏图钉按钮时也会调用，始终作用于主窗口。
    if let Some(main) = app.get_webview_window(crate::window::MAIN) {
        crate::window::set_pin_mode(&main, mode);
    }
}

/// 当前 Windows 强调色，之后的变化通过 `theme://accent` 事件推送。读取失败时为 `None`。
#[tauri::command]
#[specta::specta]
pub fn get_accent_colors() -> Option<crate::accent::AccentColors> {
    crate::accent::current()
}

/// 是否开机自启（读取系统中的实际注册状态）。
#[tauri::command]
#[specta::specta]
pub fn get_autostart(app: tauri::AppHandle) -> bool {
    crate::autostart::is_enabled(&app)
}

#[tauri::command]
#[specta::specta]
pub fn set_autostart(app: tauri::AppHandle, enabled: bool) -> AppResult<()> {
    crate::autostart::set_enabled(&app, enabled)
}

/// 各设置项的默认值。设置页据此判断是否显示“恢复默认”。
#[tauri::command]
#[specta::specta]
pub fn get_default_settings() -> Settings {
    Settings::default()
}

/// 保存设置并立即生效。窗口隐藏策略在下一次隐藏窗口时生效。
#[tauri::command]
#[specta::specta]
pub fn set_settings(
    window: tauri::WebviewWindow,
    config: State<'_, Config>,
    mut settings: Settings,
) -> AppResult<()> {
    if !settings.autostart_prompt {
        crate::window::release_hold(&window);
    }
    // 开机自启的记录、是否看过快速入门、用过声音的应用和连接过的设备只由后端修改（`set_autostart`、
    // 启动时的修复、`settings_window`、`app_history`），前端手中的可能已过时，保留当前的值。在 `update` 的锁内读取，
    // 同时进行的记录不会被这次保存覆盖。
    let result = config.update(|current| {
        settings.autostart = current.autostart;
        settings.quickstart_done = current.quickstart_done;
        settings.update_latest = current.update_latest.take();
        settings.update_last_check = current.update_last_check;
        settings.seen_apps = std::mem::take(&mut current.seen_apps);
        settings.seen_outputs = std::mem::take(&mut current.seen_outputs);
        *current = settings;
    });
    let app = window.app_handle();
    crate::shortcuts::apply(app);
    let amp = crate::config::amp_config(&config);
    app.state::<AudioService>()
        .post(|_| Command::SetAmp(Box::new(amp)));
    // 另一个窗口（主窗口 / 设置窗口）据此同步。保存失败时推送的即原来的设置，界面也随之恢复。
    if let Err(e) = crate::events::SettingsChangedEvent.emit(app) {
        eprintln!("[commands] 推送设置变化失败：{e}");
    }
    // 按保存后的设置（保存失败时即原来的设置）开启或关闭任务栏滚轮。
    crate::tray::set_taskbar_wheel(window.app_handle(), config.read(|s| s.taskbar_wheel));
    crate::tray::set_prewarm(window.app_handle(), config.read(|s| s.prewarm_on_hover));
    crate::tray::set_wheel_modifiers(window.app_handle());
    // 按设置中的宽度调整；保存失败时即原来的宽度。设置可能来自设置窗口，
    // 宽度只作用于主窗口，深浅色两个窗口都要改。
    if let Some(main) = app.get_webview_window(crate::window::MAIN) {
        crate::window::apply_width(&main);
        crate::window::apply_height(&main);
        crate::window::apply_theme(&main);
    }
    if let Some(settings) = app.get_webview_window(crate::settings_window::LABEL) {
        crate::window::apply_theme(&settings);
    }
    crate::tray::schedule_refresh(app);
    result
}

/// 最近一次注册快捷键时失败的项。保存设置后读取，显示在设置页对应一行下方。
#[tauri::command]
#[specta::specta]
pub fn get_shortcut_errors() -> Vec<crate::shortcuts::ShortcutError> {
    crate::shortcuts::errors()
}

/// 设置页开始 / 结束录入快捷键：录入期间暂停全局快捷键，否则按下已注册的组合时页面收不到。
#[tauri::command]
#[specta::specta]
pub fn pause_shortcuts(app: tauri::AppHandle, paused: bool) {
    crate::shortcuts::set_paused(&app, paused);
}

/// 打开设置窗口（主界面的设置按钮），放在主窗口旁边。
/// 必须是异步命令：在同步命令（主线程）中创建窗口，WebView 无法完成创建（同 `toggle_app_details`）。
#[tauri::command]
#[specta::specta]
pub async fn open_settings_window(app: tauri::AppHandle, page: Option<String>) {
    // `page`：打开后显示哪一页（如 `outputs`）；已打开时切换到这一页。
    if let Some(page) = page {
        crate::settings_window::request_page(&app, &page);
    }
    crate::window::open_settings(&app, crate::tray::rect(&app));
}

/// 主界面的设置按钮：设置窗口没打开时打开，已打开时关闭（等同于点它的关闭按钮）。
/// 必须是异步命令，原因同 `open_settings_window`。
#[tauri::command]
#[specta::specta]
pub async fn toggle_settings_window(app: tauri::AppHandle) {
    if crate::settings_window::is_open(&app) {
        crate::settings_window::close(&app);
    } else {
        crate::window::open_settings(&app, crate::tray::rect(&app));
    }
}

/// 设置窗口是否打开着（主界面挂载时读取，之后由 `settings://window` 事件更新）。
#[tauri::command]
#[specta::specta]
pub fn is_settings_window_open(app: tauri::AppHandle) -> bool {
    crate::settings_window::is_open(&app)
}

/// 关闭设置窗口（设置页的关闭按钮）。
#[tauri::command]
#[specta::specta]
pub fn close_settings_window(app: tauri::AppHandle) {
    crate::settings_window::close(&app);
}

/// 收起主窗口（主窗口里按 Esc）。
#[tauri::command]
#[specta::specta]
pub fn hide_main_window(app: tauri::AppHandle) {
    crate::window::hide_main(&app);
}

/// 设置页预览弹出动画：主窗口按当前设置收起再弹出。
#[tauri::command]
#[specta::specta]
pub fn preview_popup(app: tauri::AppHandle) {
    crate::window::preview_popup(&app);
}

/// 设置窗口首次渲染完成，此时定位并显示。
#[tauri::command]
#[specta::specta]
pub fn settings_ready(window: tauri::WebviewWindow) {
    crate::settings_window::ready(&window);
}

/// 点击应用行：显示它的详情浮窗，已在显示这个应用时隐藏。
/// `anchor_top` 为应用行上边缘相对窗口内容区的位置（逻辑像素）。
/// 必须是异步命令：Windows 上在同步命令（主线程）中创建窗口，WebView 无法完成创建。
#[tauri::command]
#[specta::specta]
pub async fn toggle_app_details(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    details: crate::details::AppDetails,
    anchor_top: f64,
) {
    crate::details::toggle(&app, window.label(), details, anchor_top);
}

/// 清空设置页“应用”列表中的记录（正在运行的应用仍会显示）。
#[tauri::command]
#[specta::specta]
pub fn clear_app_history(app: tauri::AppHandle) -> AppResult<()> {
    crate::app_history::clear_apps(&app)
}

/// 删除设置页“应用”列表中一个应用的记录（右键菜单）。
#[tauri::command]
#[specta::specta]
pub fn remove_app_history(app: tauri::AppHandle, app_id: String) -> AppResult<()> {
    crate::app_history::remove_app(&app, &app_id)
}

/// 清空设置页“设备列表”中已断开设备的记录（已连接的设备仍会显示）。
#[tauri::command]
#[specta::specta]
pub fn clear_output_history(app: tauri::AppHandle) -> AppResult<()> {
    crate::app_history::clear_outputs(&app)
}

/// 撤销“清空记录”：放回清空前的应用和设备记录（两个列表各自清空，没清的一项传空列表）。
#[tauri::command]
#[specta::specta]
pub fn restore_history(
    app: tauri::AppHandle,
    apps: Vec<crate::config::SeenApp>,
    outputs: Vec<crate::config::SeenOutput>,
) -> AppResult<()> {
    crate::app_history::restore(&app, apps, outputs)
}

/// 打开主窗口或设置窗口网页的调试面板（WebView2 开发者工具，设置页“关于”中）。
#[tauri::command]
#[specta::specta]
pub fn open_devtools(
    app: tauri::AppHandle,
    target: crate::window::DevtoolsTarget,
) -> AppResult<()> {
    crate::window::open_devtools(&app, target)
}

/// 新版本检测的状态：当前版本、上次检测到的最新版本和检测时间（设置页“关于”）。
#[tauri::command]
#[specta::specta]
pub fn get_update_status(app: tauri::AppHandle) -> crate::update::UpdateStatus {
    crate::update::status(&app)
}

/// 立即联网检测一次新版本（设置页“关于”中的“检查更新”），不受“自动检查新版本”开关影响。
#[tauri::command]
#[specta::specta]
pub async fn check_update(app: tauri::AppHandle) -> AppResult<crate::update::UpdateStatus> {
    // 请求是同步的，放到阻塞线程上，不占用异步运行时。
    tauri::async_runtime::spawn_blocking(move || crate::update::check(&app))
        .await
        .unwrap_or_else(|_| {
            Err(crate::error::AppError::new(
                crate::error::ErrorCode::NetworkFailure,
                &crate::strings::t().errors.update_check,
            ))
        })
}

/// 调试用的虚拟应用、虚拟设备数量（设置页“高级 › 调试”，见 `debug_virtual.rs`）。
#[derive(Debug, Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VirtualAudio {
    pub apps: u32,
    pub outputs: u32,
    /// 两项各自的数量上限。
    pub max: u32,
}

#[tauri::command]
#[specta::specta]
pub fn get_virtual_audio(debug: State<'_, Virtual>) -> VirtualAudio {
    let (apps, outputs) = debug.counts();
    VirtualAudio {
        apps,
        outputs,
        max: crate::debug_virtual::MAX,
    }
}

/// 设置虚拟应用、虚拟设备的数量，并向前端推送带虚拟项的完整快照。
#[tauri::command]
#[specta::specta]
pub async fn set_virtual_audio(
    app: tauri::AppHandle,
    audio: State<'_, AudioService>,
    debug: State<'_, Virtual>,
    apps: u32,
    outputs: u32,
) -> AppResult<()> {
    debug.set(apps, outputs);
    let snapshot = audio.request(Command::Snapshot).await?;
    crate::events::emit(&app, crate::audio::Update::Snapshot(snapshot));
    Ok(())
}

/// 打开 Windows 设置中的“音量合成器”或“声音”页（设置页“输出设备”右上角的链接）。
#[tauri::command]
#[specta::specta]
pub fn open_system_settings(page: crate::shell::SystemSettingsPage) -> AppResult<()> {
    crate::shell::open_system_settings(page)
}

/// 托盘图标是否已放到任务栏上（快速入门第一步）；读不到时为 `None`，见 `tray::is_promoted`。
#[tauri::command]
#[specta::specta]
pub fn is_tray_icon_promoted() -> Option<bool> {
    crate::tray::is_promoted()
}

/// 点击主窗口其他位置、列表滚动或开始拖动时隐藏详情浮窗。
#[tauri::command]
#[specta::specta]
pub fn hide_app_details(app: tauri::AppHandle) {
    crate::details::hide(&app);
}

/// 在资源管理器中打开文件所在的文件夹并选中它（详情浮窗中点击路径）。
#[tauri::command]
#[specta::specta]
pub fn reveal_in_folder(path: String) -> AppResult<()> {
    crate::shell::reveal_in_folder(&path)
}

/// 用默认浏览器打开网址（设置页“关于”中的链接）。
#[tauri::command]
#[specta::specta]
pub fn open_url(url: String) -> AppResult<()> {
    crate::shell::open_url(&url)
}

/// 在资源管理器中选中设置文件；还没保存过设置（文件不存在）时打开所在文件夹。
#[tauri::command]
#[specta::specta]
pub fn reveal_settings_file(config: State<'_, Config>) -> AppResult<()> {
    let path = config.path().ok_or_else(|| {
        crate::error::AppError::new(
            crate::error::ErrorCode::ShellFailure,
            &crate::strings::t().errors.no_settings_file,
        )
    })?;
    if path.exists() {
        crate::shell::reveal_in_folder(&path.to_string_lossy())
    } else {
        let dir = path.parent().unwrap_or(path);
        crate::shell::open_folder(dir)
    }
}

/// 详情浮窗首次加载时读取要显示的内容；之后的更新通过 `details://show` 事件推送。
#[tauri::command]
#[specta::specta]
pub fn get_app_details(app: tauri::AppHandle) -> Option<crate::details::AppDetails> {
    crate::details::current(&app)
}

/// 详情浮窗渲染完成，报告内容高度（逻辑像素），后端据此定位并显示。
#[tauri::command]
#[specta::specta]
pub fn details_ready(window: tauri::WebviewWindow, content_height: f64) {
    crate::details::ready(&window, content_height);
}

/// Windows 要求标量音量在 0–1 之间，超出范围会返回 E_INVALIDARG。
fn clamp(volume: f32) -> f32 {
    if volume.is_nan() {
        0.0
    } else {
        volume.clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::clamp;

    #[test]
    fn 音量被限制在0到1之间() {
        assert_eq!(clamp(-0.5), 0.0);
        assert_eq!(clamp(0.42), 0.42);
        assert_eq!(clamp(3.0), 1.0);
        assert_eq!(clamp(f32::NAN), 0.0);
    }
}
