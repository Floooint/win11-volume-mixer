//! 设置文件的读写：确定保存位置、读取（容错和旧版迁移）、原子写入。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime};

use super::{Settings, WindowPolicy};
use crate::error::{AppError, AppResult, ErrorCode};

const FILE_NAME: &str = "settings.json";

/// 指定设置文件的完整路径，仅用于测试（如模拟首次运行），不影响正常使用。
const PATH_ENV: &str = "VOLUME_MIXER_SETTINGS";

/// 增幅器的崩溃恢复文件，和设置文件放在一起。
const AMP_RECOVERY_FILE: &str = "amp-restore.json";

/// 当前设置中增幅器的部分，交给音频线程。
pub fn amp_config(config: &Config) -> crate::audio::AmpConfig {
    let recovery = config.path().map(|p| p.with_file_name(AMP_RECOVERY_FILE));
    config.read(|s| crate::audio::AmpConfig::from_settings(s, recovery))
}

/// 设置的内存副本，Tauri 全局状态。
pub struct Config {
    path: Option<PathBuf>,
    settings: Mutex<Settings>,
    /// 保存设置时持有（见 `update`）。音频线程记录应用和设备、主线程保存界面上的修改，
    /// 不加锁时一方的改动会被另一方盖回旧值，两边同时写临时文件还会把设置文件写坏。
    write: Mutex<()>,
    /// 启动时设置文件还不存在，即首次运行。
    first_run: bool,
    /// 启动时设置文件存在但读不出来（见 `read_settings`）。这时不保存，以免用默认值覆盖它。
    read_only: bool,
}

impl Config {
    /// 读取设置；文件不存在或损坏时使用默认值，不阻止程序启动。
    pub fn load<R: Runtime>(app: &AppHandle<R>) -> Self {
        // 用环境变量指定位置时（测试），不读取、也不迁移旧位置的设置。
        let override_path = std::env::var_os(PATH_ENV).map(PathBuf::from);
        let legacy = app
            .path()
            .app_config_dir()
            .ok()
            .map(|dir| dir.join(FILE_NAME))
            .filter(|_| override_path.is_none());
        let path = override_path.or_else(|| settings_path(legacy.as_deref()));
        let first_run = path.as_ref().is_some_and(|p| !p.exists())
            && legacy.as_ref().is_none_or(|p| !p.exists());
        // 新位置还没有设置文件时，读取旧位置的，并复制到新位置。
        let source = match (&path, &legacy) {
            (Some(p), Some(old)) if !p.exists() && old.exists() => {
                if let Err(e) = fs::copy(old, p) {
                    eprintln!("[config] 无法把设置复制到 {}：{e}", p.display());
                }
                Some(old.clone())
            }
            _ => path.clone(),
        };
        eprintln!("[config] 设置文件：{:?}", path);
        let (settings, read_only) = match source.as_deref().map(read_settings) {
            Some(Ok(settings)) => (settings, false),
            Some(Err(e)) => {
                // 文件在却读不出来时用默认值启动，但不写回，免得把用户的设置覆盖掉。
                eprintln!("[config] 无法读取设置文件，本次运行不保存设置：{e}");
                (None, true)
            }
            None => (None, false),
        };
        let mut settings = settings.unwrap_or_default().normalized();

        // 仅开发版，用于对比测量。改的是内存里的设置，之后保存时会写进设置文件，所以正式版不读它。
        if cfg!(debug_assertions) {
            match std::env::var("VOLUME_MIXER_WINDOW").as_deref() {
                Ok("resident" | "keep") => settings.window_policy = WindowPolicy::Resident,
                Ok("silent" | "destroy") => settings.window_policy = WindowPolicy::Silent,
                Ok("smart") => settings.window_policy = WindowPolicy::Smart,
                _ => {}
            }
        }

        Self {
            path,
            settings: Mutex::new(settings),
            write: Mutex::new(()),
            first_run,
            read_only,
        }
    }

    /// 设置文件的位置；无法确定位置（不能保存设置）时为 `None`。
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub fn is_first_run(&self) -> bool {
        self.first_run
    }

    pub fn get(&self) -> Settings {
        self.settings.lock().map(|s| s.clone()).unwrap_or_default()
    }

    /// 只读取需要的几项，不复制整份设置（托盘图标随音量频繁刷新时使用）。
    pub fn read<T>(&self, f: impl FnOnce(&Settings) -> T) -> T {
        match self.settings.lock() {
            Ok(settings) => f(&settings),
            Err(_) => f(&Settings::default()),
        }
    }

    /// 在当前设置上修改并保存。读取、修改、写入文件、替换内存副本在 `write` 锁内一次完成，
    /// 多个线程同时保存时改动不会互相覆盖。写入失败时内存中的设置保持不变。
    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> AppResult<()> {
        let _write = self.write.lock().map_err(|_| save_failed())?;
        let mut settings = self.get();
        f(&mut settings);
        let settings = settings.normalized();
        let path = self
            .path
            .as_ref()
            .filter(|_| !self.read_only)
            .ok_or_else(save_failed)?;
        let text = serde_json::to_string_pretty(&settings).map_err(|_| save_failed())?;
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| log_io(&e))?;
        }
        write_atomic(path, text.as_bytes()).map_err(|e| log_io(&e))?;
        *self.settings.lock().map_err(|_| save_failed())? = settings;
        Ok(())
    }
}

/// 设置文件的位置：程序所在目录（可写时），否则为旧位置（应用配置目录）。
/// 保存时要在同一目录创建临时文件，所以即使程序目录中已有设置文件，目录不可写时也改用旧位置，
/// 并把程序目录中的设置复制过去（旧位置还没有设置时）。
fn settings_path(legacy: Option<&Path>) -> Option<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let Some(dir) = exe_dir else {
        return legacy.map(Path::to_path_buf);
    };
    let local = dir.join(FILE_NAME);
    if is_writable(&dir) {
        return Some(local);
    }
    let legacy = legacy?;
    if local.exists() && !legacy.exists() {
        let copied = legacy
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::copy(&local, legacy));
        if let Err(e) = copied {
            eprintln!("[config] 无法把设置复制到 {}：{e}", legacy.display());
        }
    }
    Some(legacy.to_path_buf())
}

/// 能否在目录中创建文件：试着创建一个临时文件再删除。
fn is_writable(dir: &Path) -> bool {
    let probe = dir.join(".settings-write-test");
    let created = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    if created {
        let _ = fs::remove_file(&probe);
    }
    created
}

/// 读取并解析设置文件。文件不存在或无法解析时返回 `Ok(None)`（无法解析的原文件备份为 `.json.bad`）；
/// 文件存在但读不出来时返回 `Err`。启动时文件可能正被杀毒软件或同步盘占用，所以失败后稍等重试几次。
fn read_settings(p: &Path) -> std::io::Result<Option<Settings>> {
    let mut attempt = 0;
    let bytes = loop {
        match fs::read(p) {
            Ok(bytes) => break bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) if attempt >= 4 => return Err(e),
            Err(_) => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
    };
    let backup = || {
        // 保留原文件，之后保存设置时不会把用户的数据悄悄覆盖掉。
        let backup = p.with_extension("json.bad");
        eprintln!("[config] 原设置文件备份为 {}", backup.display());
        let _ = fs::copy(p, backup);
    };
    // 旧版记事本保存时会加上 BOM，serde_json 不接受。
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => std::borrow::Cow::Borrowed(text),
        Err(_) => {
            // 用其他编码（如 GBK）保存过：非 UTF-8 的部分（通常是中文别名）会变成乱码，其余设置保留。
            eprintln!("[config] 设置文件不是 UTF-8 编码");
            backup();
            String::from_utf8_lossy(bytes)
        }
    };
    let parsed = parse_lenient(&text);
    if parsed.is_none() {
        eprintln!("[config] 设置文件无法解析，使用默认值");
        backup();
    }
    Ok(parsed)
}

/// 先写入同目录的临时文件并刷到磁盘，再替换原文件：中途崩溃或断电时原文件保持完整。
pub(crate) fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("json.tmp");
    let mut file = fs::File::create(&tmp)?;
    file.write_all(contents)?;
    file.sync_all()?;
    drop(file);
    // Windows 上 `rename` 会覆盖已存在的目标文件。目标正被杀毒软件、同步盘或编辑器短暂占用时
    // 会失败（拒绝访问），稍等重试几次。
    let mut attempt = 0;
    loop {
        match fs::rename(&tmp, path) {
            Err(_) if attempt < 4 => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            result => return result,
        }
    }
}

/// 解析设置文件。整体解析失败时逐项尝试：无法解析的项使用默认值，其余项保留。
/// 整个文件都不是 JSON 对象时返回 `None`。
fn parse_lenient(text: &str) -> Option<Settings> {
    let serde_json::Value::Object(mut fields) = serde_json::from_str(text).ok()? else {
        return None;
    };
    migrate(&mut fields);
    if let Ok(settings) = serde_json::from_value(serde_json::Value::Object(fields.clone())) {
        return Some(settings);
    }
    let serde_json::Value::Object(mut merged) = serde_json::to_value(Settings::default()).ok()?
    else {
        return None;
    };
    for (key, value) in fields {
        let mut trial = merged.clone();
        trial.insert(key.clone(), value);
        if serde_json::from_value::<Settings>(serde_json::Value::Object(trial.clone())).is_ok() {
            merged = trial;
        } else {
            eprintln!("[config] 设置项 {key} 无法解析，使用默认值");
        }
    }
    serde_json::from_value(serde_json::Value::Object(merged)).ok()
}

/// 旧版设置改名或改类型后的迁移，见 `migrate_bounce`、`migrate_output_row`。
fn migrate(fields: &mut serde_json::Map<String, serde_json::Value>) {
    migrate_output_row(fields);
    migrate_bounce(fields);
}

/// 旧版开关“快捷切换”（`outputQuickSwitch`）改为三档 `outputRow`：开为常用设备，关为设备名。
fn migrate_output_row(fields: &mut serde_json::Map<String, serde_json::Value>) {
    let quick = fields.remove("outputQuickSwitch").and_then(|v| v.as_bool());
    if quick == Some(true) && !fields.contains_key("outputRow") {
        fields.insert("outputRow".into(), "favorites".into());
    }
}

/// 旧版回弹设置改为开关 `bounce`：三档（`"off"` / `"inner"` / `"outer"`）中关为关，其余为开；
/// 更早的两个开关“回弹动画”（`sliderBounce`）和“列表滚到头回弹”（`listBounce`）按前者取值。
fn migrate_bounce(fields: &mut serde_json::Map<String, serde_json::Value>) {
    let slider = fields.remove("sliderBounce").and_then(|v| v.as_bool());
    fields.remove("listBounce");
    let bounce = match fields.get("bounce") {
        Some(serde_json::Value::String(level)) => level != "off",
        Some(_) => return,
        None => match slider {
            Some(on) => on,
            None => return,
        },
    };
    fields.insert("bounce".into(), bounce.into());
}

fn save_failed() -> AppError {
    AppError::new(
        ErrorCode::ConfigFailure,
        &crate::strings::t().errors.save_settings,
    )
}

fn log_io(e: &std::io::Error) -> AppError {
    eprintln!("[config] 写入设置失败：{e}");
    save_failed()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{OutputRow, SavedApp};

    #[test]
    fn 读取带bom或非utf8编码的设置文件() {
        let dir = std::env::temp_dir().join(format!("volume-mixer-read-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);

        fs::write(&path, b"\xEF\xBB\xBF{\"fontScale\":110}").unwrap();
        let settings = read_settings(&path).unwrap().unwrap();
        assert_eq!(settings.font_scale, 110);

        // GBK 编码的“中”，其余设置仍然保留。
        fs::write(&path, b"{\"fontScale\":110,\"x\":\"\xD6\xD0\"}").unwrap();
        let settings = read_settings(&path).unwrap().unwrap();
        assert_eq!(settings.font_scale, 110);
        assert!(path.with_extension("json.bad").exists(), "原文件应当备份");

        assert!(read_settings(&dir.join("missing.json")).unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 设置文件被占用时不覆盖它() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("volume-mixer-locked-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        fs::write(&path, b"{\"fontScale\":110}").unwrap();

        // 不允许共享读取，模拟杀毒软件或同步盘独占打开。
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(read_settings(&path).is_err());
        drop(lock);

        let config = Config {
            path: Some(path.clone()),
            settings: Mutex::new(Settings::default()),
            write: Mutex::new(()),
            first_run: false,
            read_only: true,
        };
        assert!(config.update(|s| s.font_scale = 100).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{\"fontScale\":110}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 多个线程同时保存时改动都不丢() {
        // 音频线程记录应用和设备、主线程保存界面上的修改，两边同时保存。设置文件写在临时目录。
        let dir = std::env::temp_dir().join(format!("volume-mixer-config-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        let config = Config {
            path: Some(path.clone()),
            settings: Mutex::new(Settings::default()),
            write: Mutex::new(()),
            first_run: false,
            read_only: false,
        };
        const N: usize = 40;
        std::thread::scope(|scope| {
            for thread in 0..2 {
                let config = &config;
                scope.spawn(move || {
                    for i in 0..N {
                        let app = SavedApp {
                            app_id: format!("{thread}-{i}"),
                            name: "x".into(),
                        };
                        config
                            .update(|s| match thread {
                                0 => s.pinned_apps.push(app),
                                _ => s.hidden_apps.push(app),
                            })
                            .unwrap();
                    }
                });
            }
        });
        let check = |s: &Settings, place: &str| {
            assert_eq!(s.pinned_apps.len(), N, "{place}中置顶的应用有丢失");
            assert_eq!(s.hidden_apps.len(), N, "{place}中隐藏的应用有丢失");
        };
        check(&config.get(), "内存");
        let text = fs::read_to_string(&path).unwrap();
        let _ = fs::remove_dir_all(&dir);
        let saved: Settings = serde_json::from_str(&text).expect("设置文件被写坏");
        check(&saved, "设置文件");
    }

    #[test]
    fn 某一项无法解析时只让该项使用默认值() {
        let text = r#"{"windowWidth": 400, "theme": "未来的主题", "wheelOsd": false}"#;
        let settings = parse_lenient(text).expect("其余项应能读取");
        assert_eq!(settings.window_width, 400);
        assert!(!settings.wheel_osd);
        assert_eq!(settings.theme, Settings::default().theme);
    }

    #[test]
    fn 半截文件无法解析() {
        assert!(parse_lenient(r#"{"windowWidth": 4"#).is_none());
    }

    #[test]
    fn 原子写入会覆盖已有文件且不留临时文件() {
        let dir = std::env::temp_dir().join(format!("volume-mixer-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        write_atomic(&path, b"old").unwrap();
        write_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert!(!path.with_extension("json.tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn 旧版快捷切换开关改为设备行三档() {
        let parse = |json: &str| parse_lenient(json).unwrap().output_row;
        assert_eq!(parse(r#"{"outputQuickSwitch":true}"#), OutputRow::Favorites);
        assert_eq!(parse(r#"{"outputQuickSwitch":false}"#), OutputRow::Name);
        assert_eq!(parse(r#"{"outputRow":"hidden"}"#), OutputRow::Hidden);
    }

    #[test]
    fn 旧版回弹设置改为开关() {
        let parse = |json: &str| parse_lenient(json).unwrap().bounce;
        assert!(!parse(r#"{"bounce":"off"}"#));
        assert!(parse(r#"{"bounce":"inner"}"#));
        assert!(parse(r#"{"bounce":"outer"}"#));
        assert!(!parse(r#"{"sliderBounce":false,"listBounce":true}"#));
        assert!(parse(r#"{"sliderBounce":true,"listBounce":false}"#));
        assert!(
            parse(r#"{"listBounce":false}"#),
            "没有回弹动画的旧版用默认值"
        );
        assert!(parse(r#"{}"#), "新装默认开启");
        assert!(
            parse(r#"{"sliderBounce":false,"bounce":"outer"}"#),
            "已有新设置时不覆盖"
        );
        assert!(!parse(r#"{"sliderBounce":true,"bounce":false}"#));
    }
}
