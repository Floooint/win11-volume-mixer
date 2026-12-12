//! 用户设置：保存在程序所在目录的 `settings.json`，便于备份和随程序一起移动。
//! 程序目录不可写（如安装到 Program Files）时，改存到应用配置目录（`%APPDATA%\<identifier>`）。
//! 旧版本的设置保存在应用配置目录，首次使用新位置时复制过来（不删除旧文件）。
//!
//! 写入时先写临时文件再替换，中途崩溃不会留下半截文件。读取时某一项无法解析（如降级后
//! 遇到新版本的取值）只让该项使用默认值；整个文件都无法解析时先备份为 `settings.json.bad`。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime};

use crate::animation::FPS_RANGE;
use crate::error::{AppError, AppResult, ErrorCode};

const FILE_NAME: &str = "settings.json";
/// 指定设置文件的完整路径，仅用于测试（如模拟首次运行），不影响正常使用。
const PATH_ENV: &str = "VOLUME_MIXER_SETTINGS";

/// “智能”模式释放界面前等待的秒数范围。
pub const SMART_SECONDS_RANGE: std::ops::RangeInclusive<u32> = 10..=600;
const DEFAULT_SMART_SECONDS: u32 = 60;

/// 主窗口加载超时的秒数范围：打开请求超过这个时间页面还没渲染完成，就销毁窗口，下次打开时重建。
pub const LOAD_TIMEOUT_RANGE: std::ops::RangeInclusive<u32> = 1..=30;
/// 托盘区停留多久后预加载（毫秒）的取值范围。
pub const PREWARM_DELAY_RANGE: std::ops::RangeInclusive<u32> = 0..=1000;
const DEFAULT_LOAD_TIMEOUT: u32 = 3;

/// 音量渐变的毫秒数范围。
pub const VOLUME_FADE_MS_RANGE: std::ops::RangeInclusive<u32> = 100..=1000;
const DEFAULT_VOLUME_FADE_MS: u32 = 300;

/// 每次调节的百分点：托盘 / 任务栏滚轮、按住键 + 滚轮每格，音量快捷键每按一次。
pub const WHEEL_STEP_RANGE: std::ops::RangeInclusive<u32> = 1..=100;
const DEFAULT_WHEEL_STEP: u32 = 2;

/// 窗口宽度范围（逻辑像素），须与 `tauri.conf.json` 的 `minWidth` / `maxWidth` 一致。
pub const WIDTH_RANGE: std::ops::RangeInclusive<u32> = 200..=800;
const DEFAULT_WIDTH: u32 = 340;

/// 主窗口最小高度、最大高度的范围：占屏幕高度的百分比。用百分比而不是像素，换显示器、改缩放后
/// 不用重新设置，滑块的每一段也都有效（像素值超过屏幕后再往上调没有变化）。
/// 最小高度另有 160 逻辑像素的下限（见 `window::fitted_height`），因此可以从 0 开始。
pub const MIN_HEIGHT_PERCENT_RANGE: std::ops::RangeInclusive<u32> = 0..=100;
pub const MAX_HEIGHT_PERCENT_RANGE: std::ops::RangeInclusive<u32> = 20..=100;
const DEFAULT_MAX_HEIGHT_PERCENT: u32 = 80;

/// 主窗口的字号缩放（百分比），只缩放文字，不缩放间距。
pub const FONT_SCALE_RANGE: std::ops::RangeInclusive<u32> = 90..=120;

/// 窗口隐藏后的运行模式。各项的内存和打开耗时为 release 构建实测。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WindowPolicy {
    /// 常驻：只隐藏窗口。打开约 20 ms，常驻内存约 195 MB。
    #[serde(alias = "keep")]
    Resident,
    /// 静默：隐藏即释放界面。打开约 0.55 秒，常驻内存约 3 MB。
    #[serde(alias = "destroy")]
    Silent,
    /// 智能：隐藏后保留界面，连续 `smart_release_seconds` 秒未打开才释放。
    #[default]
    Smart,
}

/// 界面深浅色。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    /// 跟随 Windows 的“应用模式”。
    #[default]
    System,
    Light,
    Dark,
}

/// 界面的英文字体（含数字），中文始终用系统字体。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FontMode {
    /// 程序自带的英文字体 Allo，中文仍用系统字体。
    #[default]
    Bundled,
    /// Windows 的系统字体（Segoe UI、微软雅黑）。
    System,
}

/// 主窗口的圆角风格。每一档里面板、卡片、应用行、按钮的圆角分别设定（见 src/index.css），
/// 不让用户自由调数值：套在一起的控件内外圆角要对得上，任意数值很难都好看。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CornerStyle {
    Square,
    Slight,
    #[default]
    Standard,
    Round,
}

/// 主窗口的界面密度：只改应用行、卡片的上下内边距和行间距（见 src/index.css），按钮、图标尺寸不变。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Density {
    Compact,
    #[default]
    Standard,
    Spacious,
    ExtraSpacious,
}

/// 主窗口音量滑块的样式。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SliderStyle {
    /// 细轨道配圆拖柄。
    Classic,
    /// 和设置页的滑块一样，白色拖柄嵌在粗轨道里。默认，与“标准”预设一致。
    #[default]
    Capsule,
}

/// 主窗口音量滑块的轨道粗细，经典和胶囊样式各按自己的尺寸取三档（见 src/index.css）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrackThickness {
    Thin,
    #[default]
    Standard,
    Thick,
}

/// 界面动效的强度（不含窗口弹出动画，它有单独的设置）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MotionLevel {
    /// 播放全部动效；系统开启“减少动画”时按“减弱”处理。
    #[default]
    Full,
    /// 去掉位移、缩放和回弹，只保留淡入淡出。
    Reduced,
    /// 不播放动效，变化直接完成。
    Off,
}

/// 一行文字放不下时怎么显示，悬停时都显示全文（见 src/components/OverflowText.tsx）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TextOverflow {
    /// 来回滚动显示全文；界面动效为减弱或关闭时按省略号处理。
    #[default]
    Marquee,
    /// 截断，末尾显示“…”。
    Ellipsis,
}

/// 窗口弹出（滑入 / 滑出）的方向。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PopupDirection {
    /// 跟随任务栏所在的边：任务栏在底部时从下往上，在顶部时从上往下，在左右两侧时横向滑入。
    #[default]
    Auto,
    /// 从下往上滑入，向下滑出。
    FromBottom,
    /// 从上往下滑入，向上滑出。
    FromTop,
    /// 从左往右滑入，向左滑出。
    FromLeft,
    /// 从右往左滑入，向右滑出。
    FromRight,
}

/// 窗口弹出动画的样式。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PopupStyle {
    /// 从附近一小段距离滑入，滑出屏幕。
    Slide,
    /// 从屏幕边缘整段滑入，滑出屏幕。
    #[default]
    SlideFromEdge,
    /// 不播放动画，直接显示 / 隐藏。
    None,
}

/// 在哪些固定方式下可以按住标题栏拖动主窗口（固定方式见 `window::PinMode`）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PanelDrag {
    Never,
    /// 定住时（含定住并置顶）。
    #[default]
    Pinned,
    /// 任何固定方式下都可以，包括失焦隐藏的正常方式。
    Always,
}

/// 窗口弹出动画的速度。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PopupSpeed {
    Fast,
    #[default]
    Normal,
    Slow,
}

impl PopupSpeed {
    /// 动画时长的倍数。
    pub fn duration_factor(self) -> f64 {
        match self {
            Self::Fast => 0.5,
            Self::Normal => 1.0,
            Self::Slow => 2.0,
        }
    }
}

/// 场景中一个应用的音量。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneApp {
    pub app_id: String,
    pub name: String,
    /// 音量（0–1）。
    pub volume: f64,
    pub muted: bool,
}

/// 音量场景：一组应用的音量组合，一键切换（如“游戏”“会议”“音乐”）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    /// 场景标识，创建时由前端生成，不随改名变化。
    pub id: String,
    pub name: String,
    pub apps: Vec<SceneApp>,
}

/// 托盘图标样式，见 `tray/glyph.rs`。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrayStyle {
    /// 与 Windows 自带的音量图标一致，随音量分档变化。
    #[default]
    Speaker,
    Headphones,
    /// 音符。
    Note,
    /// 显示音量数字。
    Number,
}

/// 置顶或隐藏的应用。记下名称，应用没在运行时也能在设置页中显示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedApp {
    pub app_id: String,
    pub name: String,
}

/// 隐藏的输出设备。记下名称，设备断开时也能在设置页中显示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedOutput {
    pub id: String,
    pub name: String,
}

/// 重命名的输出设备。`name` 为设备原来的名称，设备断开时设置页也能显示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutputAlias {
    pub id: String,
    pub name: String,
    /// 用户起的名称，界面和托盘中优先显示。
    pub alias: String,
}

/// 常用输出设备按钮上的图标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DeviceIcon {
    Speaker,
    Headphones,
    Headset,
    Monitor,
    Tv,
    Laptop,
}

/// 常用输出设备，主窗口上显示为一个切换按钮。记下名称，设备断开时也能显示。
/// 按钮上的名称用设备的重命名（`output_aliases`），不另存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteOutput {
    pub id: String,
    pub name: String,
    /// `None` 表示按设备类型显示图标。
    pub icon: Option<DeviceIcon>,
}

/// 总音量卡片里音量条上方那一行显示什么。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum OutputRow {
    /// 当前设备名，点击打开设备列表。
    #[default]
    Name,
    /// 常用设备按钮，点击即切换（“显示输出设备”选“常用设备”）。
    Favorites,
    /// 不显示：点卡片或右键“打开设备列表”切换设备。
    Hidden,
}

/// 主窗口常用设备按钮的样式。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum OutputButtonStyle {
    /// 分段控件：按钮合在一条底色里，选中的一段为卡片色。
    Segmented,
    /// 浅色按钮：选中的为浅色强调底，其余没有边框和底色。默认，与“标准”预设一致。
    #[default]
    Light,
    /// 紧凑图标：只有图标，放在“总音量”标题行右侧。
    Compact,
}

/// 常用输出设备的最大数量：340 px 宽的窗口中，再加一个“其他”按钮刚好放下。
pub const MAX_FAVORITE_OUTPUTS: usize = 4;

/// 重命名的应用。`name` 为原来的应用名，应用没在运行时设置页也能显示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppAlias {
    pub app_id: String,
    pub name: String,
    /// 用户起的名称，界面中优先显示。
    pub alias: String,
}

/// 重命名的最大长度（字符）。
pub const MAX_ALIAS_CHARS: usize = 40;

/// 用过声音的应用，设置页“应用”列表据此显示没在运行的应用。由后端在应用出现和退出时记录
/// （见 `app_history.rs`），按最近一次出现或退出的时间排列，新的在前。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SeenApp {
    pub app_id: String,
    pub name: String,
    /// 图标来源，与 `AppAudio::icon` 相同。
    pub icon: Option<String>,
    pub process_name: Option<String>,
    pub exe_path: Option<String>,
    /// 最近一次出现或退出的时间，自 1970 年起的毫秒数。
    pub last_seen: f64,
}

/// 增幅器、音量减小的两种模式，只能开一个。两边不能都是整体。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AmpMode {
    /// 只放大加入增幅器的应用，各自一个增幅值。
    #[default]
    Apps,
    /// 除本程序和系统声音外所有应用用同一个增幅值。
    Overall,
}

/// 加入增幅器的应用。记下名称，应用没在运行时设置页也能显示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AmpApp {
    pub app_id: String,
    pub name: String,
    /// 增幅（百分比，按总音量：100 为原音量，200 为 2 倍）。
    pub boost: u32,
}

/// 增幅的下限、默认上限和打开“允许最高 1000 倍”后的上限（百分比）。
pub const AMP_BOOST_MIN: u32 = 100;
pub const AMP_BOOST_MAX: u32 = 1000;
pub const AMP_BOOST_MAX_EXTENDED: u32 = 100_000;
/// 压低比例（百分比）的范围。
pub const AMP_DUCK_RANGE: std::ops::RangeInclusive<u32> = 1..=30;

/// 加入音量减小的应用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReduceApp {
    pub app_id: String,
    pub name: String,
    /// 减小到用户音量的百分之几（100 为不减小）。
    pub percent: u32,
}

/// 音量减小比例（百分比）的范围。
pub const REDUCE_RANGE: std::ops::RangeInclusive<u32> = 1..=100;

/// 后台静音名单里的应用切到后台时怎么处理。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundAction {
    #[default]
    Mute,
    /// 调到原音量的 `background_lower_percent`%。
    Lower,
}

/// 加入后台静音的应用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundApp {
    pub app_id: String,
    pub name: String,
    pub action: BackgroundAction,
}

/// 后台静音“调低”比例（百分比）的范围。
pub const BACKGROUND_LOWER_RANGE: std::ops::RangeInclusive<u32> = 1..=99;

/// 最多记录的应用数，超出时去掉最久没出现的。
pub const MAX_SEEN_APPS: usize = 50;

/// 连接过的输出设备，设置页“设备列表”据此显示已断开的设备。由后端在设备连接和断开时记录
/// （见 `app_history.rs`），按最近一次连接或断开的时间排列，新的在前。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SeenOutput {
    pub id: String,
    pub name: String,
    pub kind: crate::audio::OutputKind,
    /// 最近一次连接或断开的时间，自 1970 年起的毫秒数。
    pub last_seen: f64,
}

/// 最多记录的输出设备数，超出时去掉最久没连接的。
pub const MAX_SEEN_OUTPUTS: usize = 30;

/// 分组中的一个应用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMember {
    pub app_id: String,
    pub name: String,
    /// 该应用在组音量 100% 时的音量（0–1）。实际音量 = 此值 × 组音量。
    pub full_volume: f64,
}

/// 应用分组：组内应用在主窗口合并为一行，由组音量按比例统一调节。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppGroup {
    /// 分组标识，创建时由前端生成，不随改名变化。
    pub id: String,
    pub name: String,
    pub apps: Vec<GroupMember>,
    /// 组音量（0–1）。组内应用的音量 = 该应用在组音量 100% 时的音量 × 组音量。
    pub volume: f64,
    /// 在主窗口中展开显示组内应用。
    #[serde(default)]
    pub expanded: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub window_policy: WindowPolicy,
    /// 智能模式下，窗口隐藏多少秒后释放界面。
    pub smart_release_seconds: u32,
    /// 鼠标在任务栏右侧的托盘区停留 `prewarm_delay_ms` 毫秒后在后台预先创建窗口，点击托盘图标即可直接显示；
    /// 移出托盘区 5 秒后释放。只对需要新建窗口的情况（静默模式、智能模式释放后）起作用。默认开启。
    pub prewarm_on_hover: bool,
    /// 鼠标在托盘区停留多久（毫秒，0–1000）才预加载，默认 0（进入即预加载）。
    pub prewarm_delay_ms: u32,
    /// 主窗口加载超时（秒，“高级 › 调试”），见 `window::watch_loading`。
    pub load_timeout_seconds: u32,
    /// 调节系统音量后播放提示音。
    pub volume_feedback: bool,
    /// 静音时在主窗口把音量调到大于 0（拖动、滚轮、输入数字），先取消静音。默认开启，与 Win11 自带面板一致。
    pub unmute_on_volume_change: bool,
    /// 音量渐变：在本程序里点击音量条、输入数字、静音 / 取消静音、用快捷键调音量时，音量在 `volume_fade_ms`
    /// 毫秒内逐渐变过去。拖动音量条、滚轮、方向键和外部修改（音量键、音量合成器）不渐变。默认开启。
    pub volume_fade: bool,
    pub volume_fade_ms: u32,
    /// 窗口滑入 / 滑出动画的帧率（帧 / 秒）。`None` 表示跟随显示器刷新率。
    pub animation_fps: Option<u32>,
    /// 窗口弹出的方向，默认跟随任务栏位置。
    pub popup_direction: PopupDirection,
    pub popup_style: PopupStyle,
    pub popup_speed: PopupSpeed,
    /// 动画保护：主窗口滑入、滑出期间不响应鼠标，免得面板经过光标时误点。默认开启。
    pub popup_guard: bool,
    /// 窗口宽度（逻辑像素）。
    pub window_width: u32,
    /// 窗口最小高度，占屏幕高度的百分比：应用少时也不低于它。默认 0，即只受 160 像素的下限限制。
    pub window_min_height_percent: u32,
    /// 窗口最大高度，占屏幕高度的百分比：应用多时不超过它，超出的部分滚动。不会超出任务栏以外的区域。
    pub window_max_height_percent: u32,
    /// 系统音量放在应用列表下方（靠近任务栏），默认开启。
    pub master_at_bottom: bool,
    /// 应用列表倒序：活跃应用排在底部，更靠近任务栏。默认开启。
    pub apps_reversed: bool,
    /// 标题栏左侧显示程序名称。
    pub show_title: bool,
    /// 标题栏显示“定住窗口”按钮。
    pub show_pin_button: bool,
    /// 标题栏显示“新建分组”按钮。
    pub show_group_button: bool,
    /// 标题栏显示“保存为场景”按钮。
    pub show_scene_button: bool,
    /// 标题栏显示“设置”按钮。隐藏后从托盘右键菜单打开设置。
    pub show_settings_button: bool,
    /// 主窗口应用行显示名称。关掉时名称行整行去掉，悬停图标显示名称（极简模式）。
    pub show_app_names: bool,
    /// 正在出声的应用名称前显示跳动的播放图标。不显示名称时也不显示。
    pub show_playing_icon: bool,
    /// 应用名称下方显示补充信息（如“输出到 耳机 · 2 个声音”），默认关闭（“标准”预设）。不显示名称时也不显示。
    pub show_app_info: bool,
    /// 总音量卡片显示“总音量”标题，默认开启。和设备行都不显示时，音量数字也不显示。
    pub show_master_title: bool,
    /// 按住标题栏拖动主窗口。位置不记住，下次打开仍贴近托盘。
    pub panel_drag: PanelDrag,
    /// 界面使用 GPU 渲染，默认开启。关闭时窗口显示期间少占约 70 MB 内存（主要是
    /// WebView2 GPU 进程），界面简单，软件渲染也足够流畅。重启程序后生效。
    pub hardware_acceleration: bool,
    pub theme: ThemeMode,
    /// 强调色 `#RRGGBB`；`None` 表示跟随 Windows 强调色。
    pub accent: Option<String>,
    pub font: FontMode,
    pub corners: CornerStyle,
    /// 主窗口的字号缩放（百分比）。
    pub font_scale: u32,
    pub density: Density,
    pub slider_style: SliderStyle,
    pub slider_track: TrackThickness,
    /// 胶囊音量滑块的轨道和拖柄随“圆角”变化；关闭时始终为圆形。
    pub slider_follow_corners: bool,
    /// 按住音量滑块时拖柄稍微缩小，松手后回弹放大。
    pub slider_press_morph: bool,
    /// 回弹动画：滑块到头还往外调、点击或滚轮调节时的回弹，以及列表、页面滚到头后继续滚动时
    /// 滚动区里的内容回弹。
    pub bounce: bool,
    pub motion: MotionLevel,
    pub text_overflow: TextOverflow,
    /// 置顶的应用，按显示顺序排列（可拖拽调整）。
    pub pinned_apps: Vec<SavedApp>,
    /// 隐藏的应用。
    pub hidden_apps: Vec<SavedApp>,
    /// 应用分组，按显示顺序排列。一个应用只属于一个分组。
    pub groups: Vec<AppGroup>,
    /// 重命名的应用。
    pub app_aliases: Vec<AppAlias>,
    /// 音量场景，按显示顺序排列。
    pub scenes: Vec<Scene>,
    /// 不在输出设备列表中显示的设备。
    pub hidden_outputs: Vec<SavedOutput>,
    /// 重命名的输出设备。
    pub output_aliases: Vec<OutputAlias>,
    pub tray_style: TrayStyle,
    /// 在任务栏任意位置滚动滚轮调节系统音量（默认只在托盘图标上）。
    pub taskbar_wheel: bool,
    /// 托盘 / 任务栏滚轮、按住键 + 滚轮每格，音量快捷键每次调节的百分点（1–100）。
    pub wheel_step: u32,
    /// 托盘 / 任务栏滚轮停止后播放提示音。
    pub wheel_feedback: bool,
    /// 有应用正在发声时，托盘 / 任务栏滚轮不播放提示音（听正在播放的声音就能感知音量）。
    pub wheel_feedback_quiet_when_playing: bool,
    /// 托盘 / 任务栏滚轮调节时显示 Windows 自带的音量浮层。
    pub wheel_osd: bool,
    /// 托盘图标颜色 `#RRGGBB`；`None` 表示跟随任务栏深浅色（深色任务栏为白色，浅色为黑色）。
    pub tray_color: Option<String>,
    /// 还没询问过是否开机自启：旧版本升级上来、注册已被删掉（见 `autostart::repair`）时为 `true`，
    /// 启动时据此打开窗口、主窗口弹出询问，回答后清除。
    pub autostart_prompt: bool,
    /// 用户在本程序中选择的开机自启，启动时据此修复被安装包删掉或路径过时的注册（见 `autostart.rs`）。
    /// `None` 表示还没记录过（0.3.0 及以前的设置文件）。只由后端修改，`set_settings` 不覆盖。
    pub autostart: Option<bool>,
    /// 已经看过快速入门。没有这一项（新装，或从没有快速入门的旧版本升级上来）时启动后显示快速入门，
    /// 关闭后记为 `true`。只记在设置文件中，删掉设置文件就会重新显示。只由后端修改，`set_settings` 不覆盖。
    pub quickstart_done: bool,
    /// 总音量卡片里的设备行（设置“显示输出设备”）：设备名、常用设备按钮或不显示。
    pub output_row: OutputRow,
    /// 常用输出设备，按按钮顺序排列，最多 `MAX_FAVORITE_OUTPUTS` 个。
    pub favorite_outputs: Vec<FavoriteOutput>,
    pub output_button_style: OutputButtonStyle,
    /// 常用设备按钮上显示设备名，默认开启。与 `output_button_icon` 至少开启一项（由设置页保证）。
    /// 紧凑图标样式只显示图标，不看这两项。
    pub output_button_name: bool,
    /// 常用设备按钮上显示图标，默认开启。
    pub output_button_icon: bool,
    /// 常用设备按钮最后显示“⋯”（打开全部设备），默认开启。
    pub output_more_button: bool,
    /// 全局快捷键，格式如 `Ctrl+Alt+V`；`None` 表示未设置。
    pub shortcut_toggle_window: Option<String>,
    pub shortcut_open_settings: Option<String>,
    /// 切换到下一个常用输出设备，只在“显示输出设备”选“常用设备”时注册。
    pub shortcut_next_output: Option<String>,
    /// 增减系统音量（每次为 `wheel_step`，按住连续调节）和切换静音。
    pub shortcut_volume_up: Option<String>,
    pub shortcut_volume_down: Option<String>,
    pub shortcut_toggle_mute: Option<String>,
    /// 切换麦克风静音（默认录音设备和默认通信设备一起切，见 `audio/mic.rs`）。
    pub shortcut_toggle_mic: Option<String>,
    /// 按住这组键滚动滚轮，在任何位置调总音量 / 前台应用的音量（见 `tray/wheel_block.rs`）。
    /// 格式如 `LCtrl+LAlt`、`CapsLock`，区分左右，最多 4 个键；`None` 表示未设置。两项不能相同。
    pub wheel_modifier_master: Option<String>,
    pub wheel_modifier_app: Option<String>,
    /// 每 30 天自动联网检测一次新版本（见 `update.rs`），默认开启。
    pub update_check: bool,
    /// 上次成功检测新版本的时间（自 1970 年起的毫秒数）和检测到的最新版本号。
    /// 只由后端修改，`set_settings` 不覆盖。
    pub update_last_check: Option<f64>,
    pub update_latest: Option<String>,
    /// 记录用过声音的应用（`seen_apps`），默认开启。关闭后不再记录，已有的记录保留。
    pub record_app_history: bool,
    /// 用过声音的应用，新的在前，最多 `MAX_SEEN_APPS` 个。只由后端修改，`set_settings` 不覆盖。
    pub seen_apps: Vec<SeenApp>,
    /// 连接过的输出设备，新的在前，最多 `MAX_SEEN_OUTPUTS` 个。只由后端修改，`set_settings` 不覆盖。
    pub seen_outputs: Vec<SeenOutput>,
    /// 启用增幅器（Beta），默认关闭。见 `audio/boost.rs`。
    pub amp_enabled: bool,
    pub amp_mode: AmpMode,
    /// 单应用模式下加入增幅器的应用。
    pub amp_apps: Vec<AmpApp>,
    /// 整体增幅模式的增幅（百分比）。
    pub amp_overall_boost: u32,
    /// 允许增幅最高到 1000 倍（默认最高 10 倍）。
    pub amp_allow_extended: bool,
    pub amp_limiter: crate::audio::LimiterMode,
    /// 放大时把原声压到用户音量的百分之几（调试用）。
    pub amp_duck_percent: u32,
    /// 启用音量减小，默认关闭。与增幅器可以同时开，见 `audio/boost.rs`。
    pub reduce_enabled: bool,
    pub reduce_mode: AmpMode,
    /// 单应用模式下加入音量减小的应用，不与 `amp_apps` 重复。
    pub reduce_apps: Vec<ReduceApp>,
    /// 整体减小模式的比例（百分比）。
    pub reduce_overall_percent: u32,
    /// 后台静音：名单里的应用切到后台时静音或调低，默认关闭。见 `audio/background.rs`。
    pub background_mute: bool,
    pub background_apps: Vec<BackgroundApp>,
    /// “调低”调到原音量的百分之几，所有应用共用。
    pub background_lower_percent: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            window_policy: WindowPolicy::default(),
            smart_release_seconds: DEFAULT_SMART_SECONDS,
            prewarm_on_hover: true,
            prewarm_delay_ms: 0,
            load_timeout_seconds: DEFAULT_LOAD_TIMEOUT,
            volume_feedback: true,
            unmute_on_volume_change: true,
            volume_fade: true,
            volume_fade_ms: DEFAULT_VOLUME_FADE_MS,
            animation_fps: None,
            popup_direction: PopupDirection::default(),
            popup_style: PopupStyle::default(),
            popup_speed: PopupSpeed::default(),
            popup_guard: true,
            window_width: DEFAULT_WIDTH,
            window_min_height_percent: *MIN_HEIGHT_PERCENT_RANGE.start(),
            window_max_height_percent: DEFAULT_MAX_HEIGHT_PERCENT,
            master_at_bottom: true,
            apps_reversed: true,
            show_title: true,
            // 标题栏默认只显示固定窗口和设置：新建分组可在应用的右键菜单中完成，
            // 保存场景按需在设置中打开。
            show_pin_button: true,
            show_group_button: false,
            show_scene_button: false,
            show_settings_button: true,
            show_app_names: true,
            show_playing_icon: true,
            show_app_info: false,
            show_master_title: true,
            panel_drag: PanelDrag::default(),
            hardware_acceleration: true,
            theme: ThemeMode::System,
            accent: None,
            font: FontMode::Bundled,
            corners: CornerStyle::Standard,
            font_scale: 100,
            density: Density::Standard,
            slider_style: SliderStyle::default(),
            slider_track: TrackThickness::Standard,
            slider_follow_corners: true,
            slider_press_morph: true,
            bounce: true,
            motion: MotionLevel::Full,
            text_overflow: TextOverflow::default(),
            pinned_apps: Vec::new(),
            hidden_apps: Vec::new(),
            groups: Vec::new(),
            app_aliases: Vec::new(),
            scenes: Vec::new(),
            hidden_outputs: Vec::new(),
            output_aliases: Vec::new(),
            tray_style: TrayStyle::default(),
            taskbar_wheel: true,
            wheel_step: DEFAULT_WHEEL_STEP,
            wheel_feedback: true,
            wheel_feedback_quiet_when_playing: false,
            wheel_osd: true,
            tray_color: None,
            autostart_prompt: false,
            autostart: None,
            quickstart_done: false,
            output_row: OutputRow::Name,
            favorite_outputs: Vec::new(),
            output_button_style: OutputButtonStyle::default(),
            output_button_name: true,
            output_button_icon: true,
            output_more_button: true,
            shortcut_toggle_window: None,
            shortcut_open_settings: None,
            shortcut_next_output: None,
            shortcut_volume_up: None,
            shortcut_volume_down: None,
            shortcut_toggle_mute: None,
            shortcut_toggle_mic: None,
            wheel_modifier_master: None,
            wheel_modifier_app: None,
            update_check: true,
            update_last_check: None,
            update_latest: None,
            record_app_history: true,
            seen_apps: Vec::new(),
            seen_outputs: Vec::new(),
            amp_enabled: false,
            amp_mode: AmpMode::default(),
            amp_apps: Vec::new(),
            amp_overall_boost: AMP_BOOST_MIN,
            amp_allow_extended: false,
            amp_limiter: crate::audio::LimiterMode::default(),
            amp_duck_percent: 3,
            reduce_enabled: false,
            reduce_mode: AmpMode::default(),
            reduce_apps: Vec::new(),
            reduce_overall_percent: *REDUCE_RANGE.end(),
            background_mute: false,
            background_apps: Vec::new(),
            background_lower_percent: 30,
        }
    }
}

impl Settings {
    /// 可以渐变的操作用的渐变时长，没开“音量渐变”时为 `None`。
    pub fn fade_time(&self) -> crate::audio::FadeTime {
        self.volume_fade
            .then(|| std::time::Duration::from_millis(self.volume_fade_ms.into()))
    }

    /// 把超出范围的值修正到合法范围，防止手动编辑设置文件写入异常值。
    fn normalized(mut self) -> Self {
        self.smart_release_seconds = self
            .smart_release_seconds
            .clamp(*SMART_SECONDS_RANGE.start(), *SMART_SECONDS_RANGE.end());
        self.load_timeout_seconds = self
            .load_timeout_seconds
            .clamp(*LOAD_TIMEOUT_RANGE.start(), *LOAD_TIMEOUT_RANGE.end());
        self.prewarm_delay_ms = self.prewarm_delay_ms.min(*PREWARM_DELAY_RANGE.end());
        self.volume_fade_ms = self
            .volume_fade_ms
            .clamp(*VOLUME_FADE_MS_RANGE.start(), *VOLUME_FADE_MS_RANGE.end());
        self.animation_fps = self
            .animation_fps
            .map(|fps| fps.clamp(*FPS_RANGE.start(), *FPS_RANGE.end()));
        self.accent = self.accent.filter(|color| is_hex_color(color));
        self.tray_color = self.tray_color.filter(|color| is_hex_color(color));
        self.pinned_apps = saved_apps(self.pinned_apps);
        self.hidden_apps = saved_apps(self.hidden_apps);
        self.groups = normalized_groups(self.groups);
        self.app_aliases = normalized_aliases(self.app_aliases);
        self.scenes = normalized_scenes(self.scenes);
        let mut seen = std::collections::HashSet::new();
        self.hidden_outputs
            .retain(|output| seen.insert(output.id.clone()));
        let mut seen = std::collections::HashSet::new();
        self.output_aliases.retain_mut(|a| {
            a.alias = a.alias.trim().chars().take(MAX_ALIAS_CHARS).collect();
            !a.alias.is_empty() && seen.insert(a.id.clone())
        });
        let mut seen = std::collections::HashSet::new();
        self.favorite_outputs
            .retain(|output| seen.insert(output.id.clone()));
        self.favorite_outputs.truncate(MAX_FAVORITE_OUTPUTS);
        for shortcut in [
            &mut self.shortcut_toggle_window,
            &mut self.shortcut_open_settings,
            &mut self.shortcut_next_output,
            &mut self.shortcut_volume_up,
            &mut self.shortcut_volume_down,
            &mut self.shortcut_toggle_mute,
            &mut self.shortcut_toggle_mic,
        ] {
            *shortcut = shortcut
                .take()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
        }
        // 无效的一组键清空（包括 0.6.0 开发期间不分左右的写法）；两组相同时只保留总音量。
        self.wheel_modifier_master = self
            .wheel_modifier_master
            .filter(|m| crate::tray::wheel_keys_valid(m));
        self.wheel_modifier_app = self.wheel_modifier_app.filter(|m| {
            crate::tray::wheel_keys_valid(m)
                && !self
                    .wheel_modifier_master
                    .as_deref()
                    .is_some_and(|master| crate::tray::wheel_keys_same(master, m))
        });
        self.window_width = self
            .window_width
            .clamp(*WIDTH_RANGE.start(), *WIDTH_RANGE.end());
        self.window_min_height_percent = self.window_min_height_percent.clamp(
            *MIN_HEIGHT_PERCENT_RANGE.start(),
            *MIN_HEIGHT_PERCENT_RANGE.end(),
        );
        self.window_max_height_percent = self.window_max_height_percent.clamp(
            *MAX_HEIGHT_PERCENT_RANGE.start(),
            *MAX_HEIGHT_PERCENT_RANGE.end(),
        );
        self.wheel_step = self
            .wheel_step
            .clamp(*WHEEL_STEP_RANGE.start(), *WHEEL_STEP_RANGE.end());
        self.font_scale = self
            .font_scale
            .clamp(*FONT_SCALE_RANGE.start(), *FONT_SCALE_RANGE.end());
        let mut seen = std::collections::HashSet::new();
        self.seen_apps
            .retain(|app| !app.app_id.starts_with("pid:") && seen.insert(app.app_id.clone()));
        self.seen_apps.truncate(MAX_SEEN_APPS);
        let mut seen = std::collections::HashSet::new();
        self.seen_outputs
            .retain(|output| seen.insert(output.id.clone()));
        self.seen_outputs.truncate(MAX_SEEN_OUTPUTS);
        let max = self.amp_boost_max();
        self.amp_overall_boost = self.amp_overall_boost.clamp(AMP_BOOST_MIN, max);
        let mut seen = std::collections::HashSet::new();
        self.amp_apps.retain_mut(|app| {
            app.boost = app.boost.clamp(AMP_BOOST_MIN, max);
            !app.app_id.starts_with("pid:") && seen.insert(app.app_id.clone())
        });
        self.amp_duck_percent = self
            .amp_duck_percent
            .clamp(*AMP_DUCK_RANGE.start(), *AMP_DUCK_RANGE.end());
        let reduce_range = |p: u32| p.clamp(*REDUCE_RANGE.start(), *REDUCE_RANGE.end());
        self.reduce_overall_percent = reduce_range(self.reduce_overall_percent);
        // 一个应用只能在一边：已在增幅器里的不再算进音量减小。
        let mut seen: std::collections::HashSet<String> =
            self.amp_apps.iter().map(|a| a.app_id.clone()).collect();
        self.reduce_apps.retain_mut(|app| {
            app.percent = reduce_range(app.percent);
            !app.app_id.starts_with("pid:") && seen.insert(app.app_id.clone())
        });
        if self.amp_mode == AmpMode::Overall && self.reduce_mode == AmpMode::Overall {
            self.reduce_mode = AmpMode::Apps;
        }
        self.background_lower_percent = self.background_lower_percent.clamp(
            *BACKGROUND_LOWER_RANGE.start(),
            *BACKGROUND_LOWER_RANGE.end(),
        );
        // 系统声音没有窗口，一直算后台，不参与。
        let mut seen = std::collections::HashSet::new();
        self.background_apps.retain(|app| {
            !app.app_id.starts_with("pid:")
                && app.app_id != crate::audio::SYSTEM_APP_ID
                && seen.insert(app.app_id.clone())
        });
        self
    }

    /// 当前允许的最大增幅（百分比）。
    pub fn amp_boost_max(&self) -> u32 {
        if self.amp_allow_extended {
            AMP_BOOST_MAX_EXTENDED
        } else {
            AMP_BOOST_MAX
        }
    }
}

/// 去重，并去掉以 PID 标识的应用：进程重启后 PID 会变，记住也没有意义。
fn saved_apps(apps: Vec<SavedApp>) -> Vec<SavedApp> {
    let mut seen = std::collections::HashSet::new();
    apps.into_iter()
        .filter(|app| !app.app_id.starts_with("pid:") && seen.insert(app.app_id.clone()))
        .collect()
}

/// 去重、去掉以 PID 标识的应用；名称去掉首尾空白并限制长度，为空的去掉。
fn normalized_aliases(aliases: Vec<AppAlias>) -> Vec<AppAlias> {
    let mut seen = std::collections::HashSet::new();
    aliases
        .into_iter()
        .filter_map(|mut a| {
            a.alias = a.alias.trim().chars().take(MAX_ALIAS_CHARS).collect();
            let keep = !a.alias.is_empty()
                && !a.app_id.starts_with("pid:")
                && seen.insert(a.app_id.clone());
            keep.then_some(a)
        })
        .collect()
}

/// 去掉重复的场景和场景中重复的应用，以及以 PID 标识的应用；音量限制在 0–1。
fn normalized_scenes(scenes: Vec<Scene>) -> Vec<Scene> {
    let mut ids = std::collections::HashSet::new();
    scenes
        .into_iter()
        .filter(|scene| ids.insert(scene.id.clone()))
        .map(|mut scene| {
            let mut apps = std::collections::HashSet::new();
            scene
                .apps
                .retain(|a| !a.app_id.starts_with("pid:") && apps.insert(a.app_id.clone()));
            for app in &mut scene.apps {
                app.volume = unit_or_full(app.volume);
            }
            scene
        })
        .collect()
}

/// 去掉重复的分组；一个应用只保留在它最先出现的分组中；组音量限制在 0–1。
fn normalized_groups(groups: Vec<AppGroup>) -> Vec<AppGroup> {
    let mut group_ids = std::collections::HashSet::new();
    let mut app_ids = std::collections::HashSet::new();
    groups
        .into_iter()
        .filter(|group| group_ids.insert(group.id.clone()))
        .map(|mut group| {
            group.apps = group
                .apps
                .into_iter()
                .filter(|app| !app.app_id.starts_with("pid:") && app_ids.insert(app.app_id.clone()))
                .map(|mut app| {
                    app.full_volume = unit_or_full(app.full_volume);
                    app
                })
                .collect();
            group.volume = unit_or_full(group.volume);
            group
        })
        .collect()
}

/// 限制在 0–1；无效值（NaN 等）按 1。
fn unit_or_full(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

/// 是否为 `#RRGGBB` 格式，防止设置文件中的异常值被写进 CSS。
fn is_hex_color(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit())
}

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

    #[test]
    fn 读取带有音量的旧应用记录() {
        // 早期测试版的应用记录带有音量，已不再使用，读取时忽略，其余照常保留。
        let old = r#"{"seenApps":[{"appId":"a.exe","name":"A","icon":null,"processName":"a.exe","exePath":null,"volume":0.5,"muted":true,"lastSeen":1}]}"#;
        let settings: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(settings.seen_apps.len(), 1);
        assert_eq!(settings.seen_apps[0].app_id, "a.exe");
    }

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
    fn 默认智能模式且等待60秒() {
        let settings = Settings::default();
        assert_eq!(settings.window_policy, WindowPolicy::Smart);
        assert_eq!(settings.smart_release_seconds, 60);
        assert!(settings.prewarm_on_hover, "默认悬停托盘区时预加载窗口");
        assert_eq!(settings.prewarm_delay_ms, 0, "默认进入托盘区即预加载");
        assert!(settings.volume_feedback, "默认开启提示音");
        assert!(settings.unmute_on_volume_change, "默认调音量时取消静音");
        assert_eq!(
            settings.fade_time(),
            Some(std::time::Duration::from_millis(300)),
            "默认渐变 300 毫秒"
        );
        assert_eq!(settings.animation_fps, None, "默认跟随显示器刷新率");
        assert_eq!(
            settings.popup_direction,
            PopupDirection::Auto,
            "默认跟随任务栏位置"
        );
        assert_eq!(
            settings.popup_style,
            PopupStyle::SlideFromEdge,
            "默认从屏幕边缘滑入"
        );
        assert_eq!(settings.popup_speed, PopupSpeed::Normal);
        assert!(settings.popup_guard, "默认开启动画保护");
        assert_eq!(settings.panel_drag, PanelDrag::Pinned, "默认定住时可以拖动");
        assert_eq!(settings.window_width, 340);
        assert!(settings.master_at_bottom, "默认系统音量置底，靠近任务栏");
        assert!(settings.apps_reversed, "默认倒序，活跃应用在底部");
        assert!(settings.hardware_acceleration, "默认开启硬件加速");
        assert!(settings.taskbar_wheel, "默认在整个任务栏上响应滚轮");
        assert_eq!(settings.wheel_step, 2);
        assert!(settings.wheel_feedback && settings.wheel_osd);
        assert!(
            settings.show_pin_button && settings.show_settings_button,
            "标题栏默认显示固定窗口和设置"
        );
        assert!(
            !settings.show_group_button && !settings.show_scene_button,
            "标题栏默认不显示新建分组和保存场景"
        );
    }

    #[test]
    fn 缺少字段时使用默认值() {
        let settings: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, Settings::default());
    }

    #[test]
    fn 序列化为驼峰命名() {
        let settings = Settings {
            window_policy: WindowPolicy::Smart,
            smart_release_seconds: 60,
            prewarm_on_hover: false,
            prewarm_delay_ms: 300,
            load_timeout_seconds: 5,
            volume_feedback: false,
            unmute_on_volume_change: false,
            volume_fade: true,
            volume_fade_ms: 400,
            animation_fps: Some(120),
            popup_direction: PopupDirection::FromTop,
            popup_style: PopupStyle::SlideFromEdge,
            popup_speed: PopupSpeed::Slow,
            popup_guard: false,
            window_width: 400,
            window_min_height_percent: 30,
            window_max_height_percent: 60,
            master_at_bottom: true,
            apps_reversed: true,
            show_title: true,
            show_pin_button: true,
            show_group_button: false,
            show_scene_button: true,
            show_settings_button: false,
            show_app_names: true,
            show_playing_icon: false,
            show_app_info: false,
            show_master_title: false,
            panel_drag: PanelDrag::Always,
            hardware_acceleration: true,
            theme: ThemeMode::Dark,
            accent: Some("#744DA9".into()),
            font: FontMode::System,
            corners: CornerStyle::Round,
            font_scale: 110,
            density: Density::Compact,
            slider_style: SliderStyle::Capsule,
            slider_track: TrackThickness::Thick,
            slider_follow_corners: false,
            slider_press_morph: false,
            bounce: false,
            motion: MotionLevel::Reduced,
            text_overflow: TextOverflow::Ellipsis,
            pinned_apps: Vec::new(),
            hidden_apps: Vec::new(),
            groups: Vec::new(),
            app_aliases: Vec::new(),
            scenes: Vec::new(),
            hidden_outputs: Vec::new(),
            output_aliases: Vec::new(),
            tray_style: TrayStyle::Number,
            taskbar_wheel: true,
            wheel_step: 4,
            wheel_feedback: false,
            wheel_feedback_quiet_when_playing: true,
            wheel_osd: true,
            tray_color: Some("#FFFFFF".into()),
            autostart_prompt: false,
            autostart: Some(true),
            quickstart_done: true,
            output_row: OutputRow::Favorites,
            favorite_outputs: vec![FavoriteOutput {
                id: "dev".into(),
                name: "耳机".into(),
                icon: Some(DeviceIcon::Headset),
            }],
            output_button_style: OutputButtonStyle::Compact,
            output_button_name: true,
            output_button_icon: false,
            output_more_button: true,
            shortcut_toggle_window: Some("Ctrl+Alt+V".into()),
            shortcut_open_settings: None,
            shortcut_next_output: None,
            shortcut_volume_up: None,
            shortcut_volume_down: None,
            shortcut_toggle_mute: Some("Ctrl+Alt+M".into()),
            shortcut_toggle_mic: Some("Ctrl+Alt+K".into()),
            wheel_modifier_master: Some("LCtrl+LAlt".into()),
            wheel_modifier_app: None,
            update_check: false,
            update_last_check: Some(1_700_000_000_000.0),
            update_latest: Some("0.6.0".into()),
            record_app_history: false,
            seen_apps: Vec::new(),
            seen_outputs: Vec::new(),
            amp_enabled: true,
            amp_mode: AmpMode::Overall,
            amp_apps: vec![AmpApp {
                app_id: "music".into(),
                name: "Music".into(),
                boost: 250,
            }],
            amp_overall_boost: 300,
            amp_allow_extended: false,
            amp_limiter: crate::audio::LimiterMode::Soft,
            amp_duck_percent: 3,
            reduce_enabled: true,
            reduce_mode: AmpMode::Apps,
            reduce_apps: vec![ReduceApp {
                app_id: "chat".into(),
                name: "Chat".into(),
                percent: 40,
            }],
            reduce_overall_percent: 100,
            background_mute: true,
            background_apps: vec![BackgroundApp {
                app_id: "game".into(),
                name: "Game".into(),
                action: BackgroundAction::Lower,
            }],
            background_lower_percent: 70,
        };
        assert_eq!(
            serde_json::to_string(&settings).unwrap(),
            r##"{"windowPolicy":"smart","smartReleaseSeconds":60,"prewarmOnHover":false,"prewarmDelayMs":300,"loadTimeoutSeconds":5,"volumeFeedback":false,"unmuteOnVolumeChange":false,"volumeFade":true,"volumeFadeMs":400,"animationFps":120,"popupDirection":"fromTop","popupStyle":"slideFromEdge","popupSpeed":"slow","popupGuard":false,"windowWidth":400,"windowMinHeightPercent":30,"windowMaxHeightPercent":60,"masterAtBottom":true,"appsReversed":true,"showTitle":true,"showPinButton":true,"showGroupButton":false,"showSceneButton":true,"showSettingsButton":false,"showAppNames":true,"showPlayingIcon":false,"showAppInfo":false,"showMasterTitle":false,"panelDrag":"always","hardwareAcceleration":true,"theme":"dark","accent":"#744DA9","font":"system","corners":"round","fontScale":110,"density":"compact","sliderStyle":"capsule","sliderTrack":"thick","sliderFollowCorners":false,"sliderPressMorph":false,"bounce":false,"motion":"reduced","textOverflow":"ellipsis","pinnedApps":[],"hiddenApps":[],"groups":[],"appAliases":[],"scenes":[],"hiddenOutputs":[],"outputAliases":[],"trayStyle":"number","taskbarWheel":true,"wheelStep":4,"wheelFeedback":false,"wheelFeedbackQuietWhenPlaying":true,"wheelOsd":true,"trayColor":"#FFFFFF","autostartPrompt":false,"autostart":true,"quickstartDone":true,"outputRow":"favorites","favoriteOutputs":[{"id":"dev","name":"耳机","icon":"headset"}],"outputButtonStyle":"compact","outputButtonName":true,"outputButtonIcon":false,"outputMoreButton":true,"shortcutToggleWindow":"Ctrl+Alt+V","shortcutOpenSettings":null,"shortcutNextOutput":null,"shortcutVolumeUp":null,"shortcutVolumeDown":null,"shortcutToggleMute":"Ctrl+Alt+M","shortcutToggleMic":"Ctrl+Alt+K","wheelModifierMaster":"LCtrl+LAlt","wheelModifierApp":null,"updateCheck":false,"updateLastCheck":1700000000000.0,"updateLatest":"0.6.0","recordAppHistory":false,"seenApps":[],"seenOutputs":[],"ampEnabled":true,"ampMode":"overall","ampApps":[{"appId":"music","name":"Music","boost":250}],"ampOverallBoost":300,"ampAllowExtended":false,"ampLimiter":"soft","ampDuckPercent":3,"reduceEnabled":true,"reduceMode":"apps","reduceApps":[{"appId":"chat","name":"Chat","percent":40}],"reduceOverallPercent":100,"backgroundMute":true,"backgroundApps":[{"appId":"game","name":"Game","action":"lower"}],"backgroundLowerPercent":70}"##
        );
    }

    #[test]
    fn 读取_0_3_0_的设置文件时新增项使用默认值() {
        let old = r##"{"windowPolicy":"resident","windowWidth":400,"hiddenOutputs":[{"id":"a","name":"音箱"}],"outputAliases":[{"id":"a","name":"音箱","alias":"客厅"}],"trayColor":"#FFFFFF","autostartPrompt":false}"##;
        let settings: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(settings.window_policy, WindowPolicy::Resident);
        assert_eq!(settings.window_width, 400);
        assert_eq!(settings.output_aliases[0].alias, "客厅");
        assert_eq!(settings.autostart, None, "旧版没有记录开机自启");
        assert_eq!(settings.output_row, OutputRow::Name);
        assert!(settings.favorite_outputs.is_empty());
        assert!(settings.output_button_name && settings.output_button_icon);
        assert_eq!(settings.output_button_style, OutputButtonStyle::Light);
        assert_eq!(settings.shortcut_toggle_window, None);
        assert!(!settings.quickstart_done, "旧版本升级上来也要显示快速入门");
    }

    #[test]
    fn 常用设备去重且最多四个() {
        let favorite = |id: &str| FavoriteOutput {
            id: id.into(),
            name: id.into(),
            icon: None,
        };
        let settings = Settings {
            favorite_outputs: ["a", "b", "a", "c", "d", "e"].map(favorite).to_vec(),
            ..Settings::default()
        }
        .normalized();
        let ids: Vec<_> = settings
            .favorite_outputs
            .iter()
            .map(|o| o.id.as_str())
            .collect();
        assert_eq!(ids, ["a", "b", "c", "d"]);
    }

    #[test]
    fn 快捷键去掉空白且空字符串视为未设置() {
        let settings = Settings {
            shortcut_toggle_window: Some("  Ctrl+Alt+V ".into()),
            shortcut_open_settings: Some("   ".into()),
            ..Settings::default()
        }
        .normalized();
        assert_eq!(
            settings.shortcut_toggle_window.as_deref(),
            Some("Ctrl+Alt+V")
        );
        assert_eq!(settings.shortcut_open_settings, None);
    }

    #[test]
    fn 帧率为空时序列化为null() {
        let json = serde_json::to_string(&Settings::default()).unwrap();
        assert!(json.contains(r#""animationFps":null"#), "{json}");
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

    #[test]
    fn 兼容旧版设置值() {
        let old: Settings = serde_json::from_str(r#"{"windowPolicy":"keep"}"#).unwrap();
        assert_eq!(old.window_policy, WindowPolicy::Resident);
        let old: Settings = serde_json::from_str(r#"{"windowPolicy":"destroy"}"#).unwrap();
        assert_eq!(old.window_policy, WindowPolicy::Silent);
    }

    #[test]
    fn 预加载停留时间最多1000毫秒() {
        let too_large = Settings {
            prewarm_delay_ms: 5000,
            ..Settings::default()
        };
        assert_eq!(too_large.normalized().prewarm_delay_ms, 1000);
    }

    #[test]
    fn 音量渐变时长限制在100到1000毫秒() {
        let fade = |volume_fade_ms| {
            Settings {
                volume_fade: true,
                volume_fade_ms,
                ..Settings::default()
            }
            .normalized()
            .fade_time()
        };
        assert_eq!(fade(0), Some(std::time::Duration::from_millis(100)));
        assert_eq!(fade(250), Some(std::time::Duration::from_millis(250)));
        assert_eq!(fade(5000), Some(std::time::Duration::from_millis(1000)));
    }

    #[test]
    fn 等待秒数被限制在10到600之间() {
        let too_small = Settings {
            smart_release_seconds: 0,
            ..Settings::default()
        };
        assert_eq!(too_small.normalized().smart_release_seconds, 10);
        let too_large = Settings {
            smart_release_seconds: 9999,
            ..Settings::default()
        };
        assert_eq!(too_large.normalized().smart_release_seconds, 600);
    }

    #[test]
    fn 增幅被限制在范围内且应用去重() {
        let app = |id: &str, boost| AmpApp {
            app_id: id.into(),
            name: id.into(),
            boost,
        };
        let settings = Settings {
            amp_apps: vec![
                app("a", 50),
                app("a", 300),
                app("b", 1500),
                app("pid:9", 200),
            ],
            amp_overall_boost: 5000,
            amp_duck_percent: 0,
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.amp_apps, vec![app("a", 100), app("b", 1000)]);
        assert_eq!(settings.amp_overall_boost, 1000);
        assert_eq!(settings.amp_duck_percent, 1);

        let settings = Settings {
            amp_allow_extended: true,
            amp_overall_boost: 200_000,
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.amp_overall_boost, 100_000);
    }

    #[test]
    fn 音量减小限制范围_不与增幅器重复_不能两边都整体() {
        let reduce = |id: &str, percent| ReduceApp {
            app_id: id.into(),
            name: id.into(),
            percent,
        };
        let settings = Settings {
            amp_apps: vec![AmpApp {
                app_id: "a".into(),
                name: "a".into(),
                boost: 200,
            }],
            reduce_apps: vec![
                reduce("a", 50),
                reduce("b", 0),
                reduce("b", 30),
                reduce("c", 500),
                reduce("pid:9", 50),
            ],
            reduce_overall_percent: 0,
            amp_mode: AmpMode::Overall,
            reduce_mode: AmpMode::Overall,
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.reduce_apps, vec![reduce("b", 1), reduce("c", 100)]);
        assert_eq!(settings.reduce_overall_percent, 1);
        assert_eq!(settings.amp_mode, AmpMode::Overall);
        assert_eq!(settings.reduce_mode, AmpMode::Apps);
    }

    #[test]
    fn 置顶和隐藏的应用去重并忽略_pid_标识() {
        let app = |id: &str| SavedApp {
            app_id: id.into(),
            name: id.into(),
        };
        let settings = Settings {
            pinned_apps: vec![app("a"), app("pid:42"), app("b"), app("a")],
            ..Settings::default()
        }
        .normalized();
        let ids: Vec<_> = settings
            .pinned_apps
            .iter()
            .map(|a| a.app_id.as_str())
            .collect();
        assert_eq!(ids, ["a", "b"]);
    }

    #[test]
    fn 一个应用只属于一个分组且组音量被限制() {
        let app = |id: &str| GroupMember {
            app_id: id.into(),
            name: id.into(),
            full_volume: 1.5,
        };
        let group = |id: &str, apps: Vec<GroupMember>, volume: f64| AppGroup {
            id: id.into(),
            name: id.into(),
            apps,
            volume,
            expanded: false,
        };
        let settings = Settings {
            groups: vec![
                group("g1", vec![app("a"), app("b")], 2.0),
                group("g2", vec![app("b"), app("c")], f64::NAN),
                group("g1", vec![app("d")], 0.5),
            ],
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.groups.len(), 2, "重复的分组标识只保留第一个");
        let ids = |g: &AppGroup| g.apps.iter().map(|a| a.app_id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&settings.groups[0]), ["a", "b"]);
        assert_eq!(ids(&settings.groups[1]), ["c"], "b 已在第一个分组中");
        assert_eq!(settings.groups[0].volume, 1.0);
        assert_eq!(settings.groups[1].volume, 1.0, "无效的组音量按 100%");
        assert_eq!(settings.groups[0].apps[0].full_volume, 1.0);
    }

    #[test]
    fn 重命名去掉空白和空名称并限制长度() {
        let alias = |id: &str, alias: &str| AppAlias {
            app_id: id.into(),
            name: id.into(),
            alias: alias.into(),
        };
        let settings = Settings {
            app_aliases: vec![
                alias("a", "  音乐  "),
                alias("b", "   "),
                alias("pid:1", "x"),
                alias("a", "重复"),
                alias("c", &"长".repeat(100)),
            ],
            ..Settings::default()
        }
        .normalized();
        let aliases: Vec<_> = settings
            .app_aliases
            .iter()
            .map(|a| (a.app_id.as_str(), a.alias.chars().count()))
            .collect();
        assert_eq!(aliases, [("a", 2), ("c", MAX_ALIAS_CHARS)]);
        assert_eq!(settings.app_aliases[0].alias, "音乐");
    }

    #[test]
    fn 场景去重并限制音量() {
        let app = |id: &str, volume: f64| SceneApp {
            app_id: id.into(),
            name: id.into(),
            volume,
            muted: false,
        };
        let scene = |id: &str, apps: Vec<SceneApp>| Scene {
            id: id.into(),
            name: id.into(),
            apps,
        };
        let settings = Settings {
            scenes: vec![
                scene("s1", vec![app("a", 1.5), app("pid:3", 0.5), app("a", 0.2)]),
                scene("s1", vec![]),
                scene("s2", vec![app("a", -1.0), app("b", f64::NAN)]),
            ],
            ..Settings::default()
        }
        .normalized();
        assert_eq!(settings.scenes.len(), 2);
        let volumes = |s: &Scene| s.apps.iter().map(|a| a.volume).collect::<Vec<_>>();
        assert_eq!(
            volumes(&settings.scenes[0]),
            [1.0],
            "重复的应用只保留第一个"
        );
        assert_eq!(volumes(&settings.scenes[1]), [0.0, 1.0]);
    }

    #[test]
    fn 格式错误的强调色被忽略() {
        let settings = |accent: &str| Settings {
            accent: Some(accent.into()),
            ..Settings::default()
        };
        assert_eq!(
            settings("#744DA9").normalized().accent.as_deref(),
            Some("#744DA9")
        );
        assert_eq!(settings("red").normalized().accent, None);
        assert_eq!(settings("#12345G").normalized().accent, None);
        assert_eq!(settings("#123;}").normalized().accent, None);
    }

    #[test]
    fn 宽度被限制在范围内() {
        let settings = |window_width| Settings {
            window_width,
            ..Settings::default()
        };
        assert_eq!(settings(100).normalized().window_width, 200);
        assert_eq!(settings(9999).normalized().window_width, 800);
        assert_eq!(settings(450).normalized().window_width, 450);
    }

    #[test]
    fn 字号缩放被限制在范围内() {
        let scale = |font_scale| {
            Settings {
                font_scale,
                ..Settings::default()
            }
            .normalized()
            .font_scale
        };
        assert_eq!((scale(0), scale(999), scale(110)), (90, 120, 110));
    }

    #[test]
    fn 高度设置被限制在范围内() {
        let settings = |window_min_height_percent, window_max_height_percent| {
            let s = Settings {
                window_min_height_percent,
                window_max_height_percent,
                ..Settings::default()
            }
            .normalized();
            (s.window_min_height_percent, s.window_max_height_percent)
        };
        assert_eq!(settings(0, 0), (0, 20));
        assert_eq!(settings(999, 999), (100, 100));
        assert_eq!(settings(30, 60), (30, 60));
        let defaults = Settings::default();
        assert_eq!(
            (
                defaults.window_min_height_percent,
                defaults.window_max_height_percent
            ),
            (0, 80),
            "默认与 0.5.0 相同：最低只受 160 px 限制，最高为屏幕的 4/5"
        );
    }

    #[test]
    fn 按住键滚轮的两组键规范化() {
        let settings = |master: &str, app: &str| {
            let s = Settings {
                wheel_modifier_master: Some(master.into()),
                wheel_modifier_app: Some(app.into()),
                ..Settings::default()
            }
            .normalized();
            (s.wheel_modifier_master, s.wheel_modifier_app)
        };
        assert_eq!(
            settings("LCtrl+LAlt", "CapsLock"),
            (Some("LCtrl+LAlt".into()), Some("CapsLock".into()))
        );
        assert_eq!(settings("Ctrl+Alt", ""), (None, None), "无效的清空");
        assert_eq!(
            settings("LCtrl+LAlt", "LAlt+LCtrl"),
            (Some("LCtrl+LAlt".into()), None),
            "两项相同时只保留总音量"
        );
    }

    #[test]
    fn 滚轮步长被限制在1到100之间() {
        let settings = |wheel_step| Settings {
            wheel_step,
            ..Settings::default()
        };
        assert_eq!(settings(0).normalized().wheel_step, 1);
        assert_eq!(settings(5).normalized().wheel_step, 5);
        assert_eq!(settings(99).normalized().wheel_step, 99);
        assert_eq!(settings(100).normalized().wheel_step, 100);
        assert_eq!(settings(500).normalized().wheel_step, 100);
    }

    #[test]
    fn 帧率被限制在30到240之间() {
        let settings = |animation_fps| Settings {
            animation_fps,
            ..Settings::default()
        };
        assert_eq!(settings(Some(5)).normalized().animation_fps, Some(30));
        assert_eq!(settings(Some(999)).normalized().animation_fps, Some(240));
        assert_eq!(settings(Some(144)).normalized().animation_fps, Some(144));
        assert_eq!(settings(None).normalized().animation_fps, None);
    }
}
