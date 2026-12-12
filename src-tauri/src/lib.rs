mod accent;
mod animation;
mod app_history;
mod audio;
mod autostart;
mod clipboard;
mod commands;
mod config;
mod context_menu;
mod debug_virtual;
mod details;
mod error;
mod events;
mod feedback;
mod foreground;
mod icon;
mod message_window;
mod settings_window;
mod shell;
mod shortcuts;
mod strings;
mod timing;
mod tray;
mod update;
mod window;

use tauri::{Manager, RunEvent};
use tauri_specta::{Builder, collect_commands, collect_events};

use crate::audio::{AudioService, Update};

fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        // 默认会把 f32 导出为 `number | null`（JSON 中 NaN 会变成 null）。
        // 音量在命令入口已限制在 0–1，Windows 返回的值也总是有限数，因此导出为 `number`。
        .semantic_types(
            specta_typescript::semantic::Configuration::empty().enable_lossless_floats(),
        )
        .commands(collect_commands![
            commands::get_snapshot,
            commands::audio_service_running,
            commands::set_master_volume,
            commands::set_master_mute,
            commands::set_app_volume,
            commands::set_app_mute,
            commands::set_group_volume,
            commands::set_group_mute,
            commands::set_amp_boost,
            commands::set_reduce_percent,
            commands::get_own_app_id,
            commands::set_default_output,
            commands::window_ready,
            commands::report_open_timing,
            commands::fit_window_height,
            commands::play_volume_feedback,
            commands::get_refresh_rate,
            commands::get_settings,
            commands::get_default_settings,
            commands::set_settings,
            commands::get_autostart,
            commands::get_pin_mode,
            commands::set_pin_mode,
            commands::get_accent_colors,
            commands::set_autostart,
            commands::toggle_app_details,
            commands::hide_app_details,
            commands::reveal_in_folder,
            commands::open_url,
            commands::reveal_settings_file,
            commands::get_app_details,
            commands::details_ready,
            commands::get_shortcut_errors,
            commands::pause_shortcuts,
            commands::open_settings_window,
            commands::toggle_settings_window,
            commands::close_settings_window,
            commands::hide_main_window,
            commands::preview_popup,
            commands::is_settings_window_open,
            commands::settings_ready,
            commands::clear_app_history,
            commands::remove_app_history,
            commands::clear_output_history,
            commands::restore_history,
            commands::open_system_settings,
            commands::is_tray_icon_promoted,
            commands::open_devtools,
            commands::get_virtual_audio,
            commands::set_virtual_audio,
            commands::get_update_status,
            commands::check_update,
        ])
        .events(collect_events![
            events::AudioSnapshotEvent,
            events::MasterChangedEvent,
            events::OutputsChangedEvent,
            events::AppUpsertEvent,
            events::AppRemoveEvent,
            accent::AccentColors,
            details::AppDetailsEvent,
            events::SettingsChangedEvent,
            events::SettingsWindowEvent,
            events::SettingsPageEvent,
            window::PanelAnchorEvent,
            window::PanelEnteringEvent,
        ])
}

/// 生成 `src/bindings.ts`。debug 构建启动时自动执行，也可通过 `cargo test` 触发。
pub fn export_bindings() {
    const PATH: &str = "../src/bindings.ts";
    specta_builder()
        .export(
            specta_typescript::Typescript::default()
                .header("// 此文件由 tauri-specta 自动生成，请勿手动修改。"),
            PATH,
        )
        .expect("导出 TypeScript 绑定失败");
    fix_optional_array_transforms(PATH);
}

/// 开启无损浮点后，tauri-specta 会为含数字的嵌套数组生成 `x.groups.map(...)` 这样的转换代码，
/// 但设置结构体带 `#[serde(default)]`，这些字段在前端是可选的，直接调用 `.map` 无法通过类型检查。
/// 这些转换只是原样复制（`i=>i`），改为可选链调用即可，运行结果不变。
fn fix_optional_array_transforms(path: &str) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let fixed = text
        .replace("settings.groups.map(", "settings.groups?.map(")
        .replace("settings.scenes.map(", "settings.scenes?.map(")
        .replace("settings.seenApps.map(", "settings.seenApps?.map(")
        .replace("settings.seenOutputs.map(", "settings.seenOutputs?.map(");
    if fixed != text {
        let _ = std::fs::write(path, fixed);
    }
}

/// 卸载前安装包以这个参数运行本程序（见 `nsis/hooks.nsh`）：把被增幅器、音量减小压低的应用还原后退出。
/// 卸载时程序会被强制结束，不还原的话这些应用一直很小声（Windows 按应用记住音量）。
const RESTORE_ARG: &str = "--restore-volumes";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    #[cfg(debug_assertions)]
    export_bindings();

    let app = tauri::Builder::default()
        // 必须第一个注册：重复启动时唤起已有窗口，新进程随即退出。
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // 卸载前还原音量（见 `RESTORE_ARG`）：正在运行的程序正常退出，退出时还原。
            if argv.iter().any(|a| a == RESTORE_ARG) {
                app.exit(0);
                return;
            }
            // 回调在插件窗口过程（WM_COPYDATA）中执行，不能在这里创建 WebView（见 `tray/wheel.rs`），
            // 先转到异步任务，再投递回事件循环。
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || window::show(&handle, tray::rect(&handle)));
            });
        }))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .manage(window::WindowState::default())
        .manage(details::DetailsState::default())
        // 必须在音频服务启动前注册：音频线程启动后立即推送第一份快照。
        .manage(app_history::AppHistory::default())
        // 必须在音频服务启动前注册：音频线程初始化后立即报告音量状态，托盘此时可能还没创建。
        .manage(tray::TrayState::default())
        .manage(accent::AccentWatcher::default())
        .manage(feedback::Feedback::default())
        // 必须在音频服务启动前注册：推送快照时会读取。
        .manage(debug_virtual::Virtual::default())
        .manage(icon::IconService::start())
        .register_asynchronous_uri_scheme_protocol(icon::SCHEME, |ctx, request, responder| {
            ctx.app_handle()
                .state::<icon::IconService>()
                .respond(request.uri().path(), |response| responder.respond(response));
        })
        .invoke_handler(builder.invoke_handler())
        .on_window_event(window::handle_event)
        .setup(move |app| {
            builder.mount_events(app);

            // 设置必须在创建窗口之前加载：窗口隐藏策略由它决定。
            app.manage(config::Config::load(app.handle()));
            // 没有在运行的程序时，自己还原后退出，不显示界面。
            if std::env::args().any(|a| a == RESTORE_ARG) {
                let mut amp = config::amp_config(&app.state::<config::Config>());
                amp.enabled = false;
                amp.reduce_enabled = false;
                amp.background.clear();
                AudioService::start(amp, |_| {}).shutdown();
                std::process::exit(0);
            }
            // 覆盖安装或更换便携版后，按记下的选择修复开机自启的注册。
            autostart::repair(app.handle());

            let handle = app.handle().clone();
            let amp = config::amp_config(&app.state::<config::Config>());
            app.manage(AudioService::start(amp, move |update| match update {
                Update::MasterStatus(status) => tray::show_status(&handle, status),
                Update::TrayOutputs(outputs) => tray::show_outputs(&handle, outputs),
                Update::MicStatus(muted) => tray::show_mic(&handle, muted),
                update => {
                    app_history::observe(&handle, &update);
                    events::emit(&handle, update);
                }
            }));
            accent::watch(app.handle());
            foreground::watch(app.handle());
            tray::create(app)?;
            shortcuts::apply(app.handle());
            update::start(app.handle());
            // 设置中没有记下看过快速入门（新装、删掉了设置文件、从旧版本升级上来）时打开窗口和
            // 快速入门；需要询问是否开机自启时打开窗口，在主窗口询问。平时启动只在托盘。
            let config = app.state::<config::Config>();
            let quickstart = !config.read(|s| s.quickstart_done);
            let ask = config.read(|s| s.autostart_prompt);
            if quickstart {
                settings_window::request_quickstart();
                // 开机自启在快速入门最后一步选择，主窗口不再同时询问。没选就关掉快速入门的，
                // 下次启动时 `autostart::repair` 会重新要求询问。
                if ask && let Err(e) = config.update(|s| s.autostart_prompt = false) {
                    eprintln!("[startup] 保存设置失败：{}", e.message);
                }
            }
            window::init(app.handle(), quickstart || ask, tray::rect(app.handle()))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");

    app.run(|app, event| match event {
        // 省内存模式下关闭最后一个窗口会触发退出请求（code 为 None），程序应继续在托盘运行。
        // 托盘菜单“退出”调用 `app.exit(0)`，code 为 Some，正常退出。
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        RunEvent::Exit => {
            // 更新正在运行的应用最近出现的时间（设置页“应用”列表中显示）。
            app_history::flush(app);
            // 在进程退出前注销 COM 回调并释放音频资源。
            app.state::<AudioService>().shutdown();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn 导出前端类型绑定() {
        super::export_bindings();
    }
}
