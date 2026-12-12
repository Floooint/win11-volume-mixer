import {
  ALargeSmall,
  ArrowDownToLine,
  ArrowUpDown,
  Bell,
  Contrast,
  Hash,
  Headphones,
  type LucideIcon,
  Monitor,
  Moon,
  MoonStar,
  Mouse,
  MoveHorizontal,
  Music,
  PanelTop,
  Power,
  RefreshCw,
  Rows3,
  Shapes,
  SlidersVertical,
  SquareRoundCorner,
  Sun,
  SunMoon,
  Tag,
  Volume2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  commands,
  type CornerStyle,
  type Density,
  type Settings_Serialize as Settings,
  type ThemeMode,
  type TrayStyle,
} from "@/bindings";
import { BackgroundApps } from "@/components/BackgroundApps";
import {
  NotchSlider,
  NumberInput,
  type PresetOption,
  PresetSlider,
  Select,
  type SelectOption,
  SettingRow,
  Slider,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { AppCardPreview, MasterCardPreview, TitleBarPreview } from "@/components/SettingPreviews";
import { fmt, t } from "@/lib/strings";
import { useSettingsStore } from "@/stores/settings";

// 设置页和快速入门共用的设置项，以及它们用到的选项和范围。各项自己读写设置，两处的外观和“恢复默认”一致。

export const THEMES: SelectOption<ThemeMode>[] = [
  { value: "system", label: t.common.followSystem, icon: Contrast },
  { value: "light", label: t.settings.themes.light, icon: Sun },
  { value: "dark", label: t.settings.themes.dark, icon: Moon },
];

export const TRAY_STYLES: SelectOption<TrayStyle>[] = [
  { value: "speaker", label: t.settings.trayStyles.speaker, icon: Volume2 },
  { value: "headphones", label: t.settings.trayStyles.headphones, icon: Headphones },
  { value: "note", label: t.settings.trayStyles.note, icon: Music },
  { value: "number", label: t.settings.trayStyles.number, icon: Hash },
];

/** 档位滑块从左到右由方到圆。 */
export const CORNERS: SelectOption<CornerStyle>[] = [
  { value: "square", label: t.settings.cornerStyles.square },
  { value: "slight", label: t.settings.cornerStyles.slight },
  { value: "standard", label: t.settings.cornerStyles.standard },
  { value: "round", label: t.settings.cornerStyles.round },
];

/** 档位滑块从左到右由密到疏。 */
export const DENSITIES: SelectOption<Density>[] = [
  { value: "compact", label: t.settings.densities.compact },
  { value: "standard", label: t.settings.densities.standard },
  { value: "spacious", label: t.settings.densities.spacious },
  { value: "extraSpacious", label: t.settings.densities.extraSpacious },
];

/** 与后端 `config::FONT_SCALE_RANGE` 保持一致。 */
export const FONT_SCALE_RANGE = [90, 120] as const;

/** 与后端 `config::WHEEL_STEP_RANGE` 保持一致。 */
export const MIN_WHEEL_STEP = 1;
export const MAX_WHEEL_STEP = 100;

/** 数值设置的档位，旁边的数字框仍可填范围内的任意值。 */
export const presets = (values: number[]): PresetOption[] =>
  values.map((value) => ({ value, label: String(value) }));
export const WHEEL_STEP_PRESETS = presets([1, 2, 5, 10, 20]);

/** 与后端 `BACKGROUND_LOWER_RANGE` 保持一致。 */
const MIN_BACKGROUND_LOWER = 1;
const MAX_BACKGROUND_LOWER = 99;
const BACKGROUND_LOWER_PRESETS = presets([30, 50, 70, 90]);

/** 字号每 5% 一档，范围内的值都在档位上。 */
export const FONT_SCALE_PRESETS = presets([90, 95, 100, 105, 110, 115, 120]);

/** 与后端 `config::WIDTH_RANGE` 保持一致。 */
const MIN_WIDTH = 200;
const MAX_WIDTH = 800;
const SIZE_STEP = 10;
export const PERCENT_STEP = 5;

/**
 * 窗口尺寸设置（窗口宽度为像素，最小高度、最大高度为屏幕高度的百分比）：拖动时只更新显示的数字，松手后
 * 保存并调整窗口（键盘调节时 Radix 在按键松开时触发 `onValueCommit`）。点击数字可直接输入，回车或失焦确认。
 */
export function SizeSetting({
  icon,
  title,
  help,
  value,
  defaultValue,
  min,
  max,
  step = SIZE_STEP,
  unit = "px",
  onCommit,
  onPreview,
}: {
  icon: LucideIcon;
  title: string;
  help?: string;
  value: number;
  defaultValue: number | undefined;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onCommit: (value: number) => void;
  /** 拖动中预览（不保存），松手后仍由 `onCommit` 保存。 */
  onPreview?: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (next: number) => {
    setDraft(next);
    if (next !== value) onCommit(next);
  };

  return (
    <SettingRow
      icon={icon}
      title={title}
      help={help}
      isDefault={defaultValue === undefined || draft === defaultValue}
      onReset={() => defaultValue !== undefined && onCommit(defaultValue)}
      below={
        <Slider
          label={title}
          value={draft}
          min={min}
          max={max}
          step={step}
          onChange={(next) => {
            setDraft(next);
            onPreview?.(next);
          }}
          onCommit={commit}
        />
      }
    >
      <span className="flex items-center gap-1.5">
        <NumberInput
          label={fmt(t.settings.sizeInput, { title, min, max, unit })}
          value={draft}
          min={min}
          max={max}
          step={step}
          onCommit={(next) => next !== null && commit(next)}
        />
        {unit}
      </span>
    </SettingRow>
  );
}

export function WidthSetting({
  value,
  defaultValue,
  onCommit,
}: {
  value: number;
  defaultValue: number | undefined;
  onCommit: (width: number) => void;
}) {
  return (
    <SizeSetting
      icon={MoveHorizontal}
      title={t.settings.windowWidth}
      value={value}
      defaultValue={defaultValue}
      min={MIN_WIDTH}
      max={MAX_WIDTH}
      onCommit={onCommit}
    />
  );
}

/**
 * 开机自启。状态直接读写系统中的注册，不经过设置文件。首次运行时在快速入门中选择，没有默认值。
 */
export function AutostartSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    commands.getAutostart().then(setEnabled);
  }, []);

  const change = async (next: boolean) => {
    setEnabled(next);
    const result = await commands.setAutostart(next);
    if (result.status === "error") {
      setError(result.error.message);
      setEnabled(await commands.getAutostart());
    } else {
      setError(null);
    }
  };

  if (enabled === null) return null;
  return (
    <SettingRow
      icon={Power}
      title={t.settings.autostart}
      below={error && <p className="text-xs text-destructive">{error}</p>}
    >
      <Switch label={t.settings.autostart} checked={enabled} onChange={(next) => void change(next)} />
    </SettingRow>
  );
}

/** 自动检查新版本的开关（“常规”页和快速入门最后一步）。 */
export function UpdateCheckSetting() {
  const enabled = useSettingsStore((s) => s.settings?.updateCheck);
  const defaultValue = useSettingsStore((s) => s.defaults?.updateCheck);
  const save = useSettingsStore((s) => s.save);
  if (enabled === undefined) return null;
  return (
    <SettingRow
      icon={RefreshCw}
      title={t.settings.updateCheck}
      description={t.settings.updateCheckHelp}
      isDefault={defaultValue === undefined || enabled === defaultValue}
      onReset={() => defaultValue !== undefined && void save({ updateCheck: defaultValue })}
    >
      <Switch
        label={t.settings.updateCheck}
        checked={enabled}
        onChange={(updateCheck) => void save({ updateCheck })}
      />
    </SettingRow>
  );
}

/** 后台静音的开关、调低比例和应用名单（“常规 › 声音”和快速入门）。 */
export function BackgroundMuteSetting() {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  if (!settings) return null;
  const s = settings;
  const isDefault = (key: "backgroundMute" | "backgroundLowerPercent") => !defaults || s[key] === defaults[key];
  const reset = (key: "backgroundMute" | "backgroundLowerPercent") =>
    defaults && void save({ [key]: defaults[key] });
  return (
    <SettingRow
      icon={MoonStar}
      title={t.background.enable}
      description={t.background.description}
      help={t.background.help}
      isDefault={isDefault("backgroundMute")}
      onReset={() => reset("backgroundMute")}
      subOpen={s.backgroundMute}
      sub={
        <SubSettings>
          <SettingRow
            title={t.background.lower}
            isDefault={isDefault("backgroundLowerPercent")}
            onReset={() => reset("backgroundLowerPercent")}
            below={
              <PresetSlider
                label={t.background.lowerLabel}
                value={s.backgroundLowerPercent}
                presets={BACKGROUND_LOWER_PRESETS}
                onChange={(v) => v !== null && save({ backgroundLowerPercent: v })}
              />
            }
          >
            <span className="flex items-center gap-1.5">
              <NumberInput
                label={t.background.lowerLabel}
                value={s.backgroundLowerPercent}
                min={MIN_BACKGROUND_LOWER}
                max={MAX_BACKGROUND_LOWER}
                step={5}
                onCommit={(v) => v !== null && save({ backgroundLowerPercent: v })}
              />
              %
            </span>
          </SettingRow>
          <SettingRow title={t.background.apps} below={<BackgroundApps />} />
        </SubSettings>
      }
    >
      <Switch
        label={t.background.enable}
        checked={s.backgroundMute}
        onChange={(backgroundMute) => save({ backgroundMute })}
      />
    </SettingRow>
  );
}

/** 共用设置项读写设置：当前设置、保存，几项是否都为默认值、把它们一起恢复默认（默认值尚未读到时视为默认）。 */
function useSettingKeys() {
  const s = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  const isDefault = (...keys: (keyof Settings)[]) =>
    !s || !defaults || keys.every((key) => s[key] === defaults[key]);
  const reset = (...keys: (keyof Settings)[]) =>
    defaults && void save(Object.fromEntries(keys.map((key) => [key, defaults[key]])));
  return { s, save, isDefault, reset };
}

export function ThemeSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={SunMoon}
      title={t.settings.theme}
      isDefault={isDefault("theme")}
      onReset={() => reset("theme")}
    >
      <NotchSlider
        label={t.settings.theme}
        value={s.theme}
        options={THEMES}
        onChange={(theme) => save({ theme })}
      />
    </SettingRow>
  );
}

export function TrayStyleSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Shapes}
      title={t.settings.trayStyle}
      isDefault={isDefault("trayStyle")}
      onReset={() => reset("trayStyle")}
    >
      <Select
        label={t.settings.trayStyleLabel}
        value={s.trayStyle}
        options={TRAY_STYLES}
        onChange={(trayStyle) => save({ trayStyle })}
      />
    </SettingRow>
  );
}

export function TitleBarCardSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={PanelTop}
      title={t.settings.titleBarCard}
      description={t.settings.titleBarCardDescription}
      isDefault={isDefault(
        "showTitle",
        "showSceneButton",
        "showGroupButton",
        "showPinButton",
        "showSettingsButton",
      )}
      onReset={() =>
        reset("showTitle", "showSceneButton", "showGroupButton", "showPinButton", "showSettingsButton")
      }
      below={
        <TitleBarPreview
          s={s}
          onChange={(patch) => {
            // 隐藏后无法再取消定住，先恢复为自动隐藏。
            if (patch.showPinButton === false) void commands.setPinMode("normal");
            void save(patch);
          }}
        />
      }
    />
  );
}

/** `onOpenOutputs`：示例里跳转到输出设备设置。 */
export function MasterCardSetting({ onOpenOutputs }: { onOpenOutputs: () => void }) {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Volume2}
      title={t.settings.masterCard}
      description={t.settings.masterCardDescription}
      // 示例里也能切换设备行，“恢复默认”一起恢复（设置页标题旁的“恢复默认”仍只管本页，设备行归输出设备页）。
      isDefault={isDefault("showMasterTitle", "outputRow")}
      onReset={() => reset("showMasterTitle", "outputRow")}
      below={
        <MasterCardPreview
          showTitle={s.showMasterTitle}
          outputRow={s.outputRow}
          hasFavorites={s.favoriteOutputs.length > 0}
          onChange={(patch) => void save(patch)}
          onOpenOutputs={onOpenOutputs}
        />
      }
    />
  );
}

export function AppCardSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Tag}
      title={t.settings.appCard}
      description={t.settings.appCardDescription}
      isDefault={isDefault("showAppNames", "showPlayingIcon", "showAppInfo")}
      onReset={() => reset("showAppNames", "showPlayingIcon", "showAppInfo")}
      below={
        <AppCardPreview
          name={s.showAppNames}
          playing={s.showPlayingIcon}
          info={s.showAppInfo}
          onChange={(patch) => void save(patch)}
        />
      }
    />
  );
}

export function CornersSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={SquareRoundCorner}
      title={t.settings.corners}
      help={t.settings.cornersHelp}
      isDefault={isDefault("corners")}
      onReset={() => reset("corners")}
    >
      <NotchSlider
        label={t.settings.corners}
        value={s.corners}
        options={CORNERS}
        onChange={(corners) => save({ corners })}
      />
    </SettingRow>
  );
}

export function FontScaleSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={ALargeSmall}
      title={t.settings.fontScale}
      help={t.settings.fontScaleHelp}
      isDefault={isDefault("fontScale")}
      onReset={() => reset("fontScale")}
      below={
        <PresetSlider
          label={t.settings.fontScale}
          value={s.fontScale}
          presets={FONT_SCALE_PRESETS}
          onChange={(fontScale) => fontScale !== null && save({ fontScale })}
        />
      }
    >
      <span className="flex items-center gap-1.5">
        <NumberInput
          label={fmt(t.settings.sizeInput, {
            title: t.settings.fontScale,
            min: FONT_SCALE_RANGE[0],
            max: FONT_SCALE_RANGE[1],
            unit: "%",
          })}
          value={s.fontScale}
          min={FONT_SCALE_RANGE[0]}
          max={FONT_SCALE_RANGE[1]}
          step={PERCENT_STEP}
          onCommit={(fontScale) => fontScale !== null && save({ fontScale })}
        />
        %
      </span>
    </SettingRow>
  );
}

export function DensitySetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Rows3}
      title={t.settings.density}
      help={t.settings.densityHelp}
      isDefault={isDefault("density")}
      onReset={() => reset("density")}
    >
      <NotchSlider
        label={t.settings.density}
        value={s.density}
        options={DENSITIES}
        onChange={(density) => save({ density })}
      />
    </SettingRow>
  );
}

export function MasterAtBottomSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={ArrowDownToLine}
      title={t.settings.masterAtBottom}
      isDefault={isDefault("masterAtBottom")}
      onReset={() => reset("masterAtBottom")}
    >
      <Switch
        label={t.settings.masterAtBottom}
        checked={s.masterAtBottom}
        onChange={(masterAtBottom) => save({ masterAtBottom })}
      />
    </SettingRow>
  );
}

export function AppsReversedSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={ArrowUpDown}
      title={t.settings.appsReversed}
      help={t.settings.appsReversedHelp}
      isDefault={isDefault("appsReversed")}
      onReset={() => reset("appsReversed")}
    >
      <Switch
        label={t.settings.appsReversed}
        checked={s.appsReversed}
        onChange={(appsReversed) => save({ appsReversed })}
      />
    </SettingRow>
  );
}

export function TaskbarWheelSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Mouse}
      title={t.settings.taskbarWheel}
      description={t.settings.taskbarWheelDescription}
      help={t.settings.taskbarWheelHelp}
      isDefault={isDefault("taskbarWheel")}
      onReset={() => reset("taskbarWheel")}
    >
      <Switch
        label={t.settings.taskbarWheel}
        checked={s.taskbarWheel}
        onChange={(taskbarWheel) => save({ taskbarWheel })}
      />
    </SettingRow>
  );
}

export function WheelStepSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={SlidersVertical}
      title={t.settings.wheelStep}
      help={t.settings.wheelStepHelp}
      isDefault={isDefault("wheelStep")}
      onReset={() => reset("wheelStep")}
      below={
        <PresetSlider
          label={t.settings.wheelStepLabel}
          value={s.wheelStep}
          presets={WHEEL_STEP_PRESETS}
          onChange={(wheelStep) => wheelStep !== null && save({ wheelStep })}
        />
      }
    >
      <span className="flex items-center gap-1.5">
        <NumberInput
          label={t.settings.wheelStepLabel}
          value={s.wheelStep}
          min={MIN_WHEEL_STEP}
          max={MAX_WHEEL_STEP}
          step={1}
          onCommit={(wheelStep) => wheelStep !== null && save({ wheelStep })}
        />
        %
      </span>
    </SettingRow>
  );
}

export function WheelOsdSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Monitor}
      title={t.settings.wheelOsd}
      help={t.settings.wheelOsdHelp}
      isDefault={isDefault("wheelOsd")}
      onReset={() => reset("wheelOsd")}
    >
      <Switch
        label={t.settings.wheelOsd}
        checked={s.wheelOsd}
        onChange={(wheelOsd) => save({ wheelOsd })}
      />
    </SettingRow>
  );
}

export function WheelFeedbackSetting() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <SettingRow
      icon={Bell}
      title={t.settings.wheelFeedback}
      isDefault={isDefault("wheelFeedback")}
      onReset={() => reset("wheelFeedback")}
      subOpen={s.wheelFeedback}
      sub={
        <SubSettings>
          <SettingRow
            title={t.settings.quietWhenPlaying}
            isDefault={isDefault("wheelFeedbackQuietWhenPlaying")}
            onReset={() => reset("wheelFeedbackQuietWhenPlaying")}
          >
            <Switch
              label={t.settings.quietWhenPlayingLabel}
              checked={s.wheelFeedbackQuietWhenPlaying}
              onChange={(wheelFeedbackQuietWhenPlaying) => save({ wheelFeedbackQuietWhenPlaying })}
            />
          </SettingRow>
        </SubSettings>
      }
    >
      <Switch
        label={t.settings.wheelFeedback}
        checked={s.wheelFeedback}
        onChange={(wheelFeedback) => save({ wheelFeedback })}
      />
    </SettingRow>
  );
}
