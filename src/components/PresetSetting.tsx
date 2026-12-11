import { WandSparkles } from "lucide-react";
import { commands, type Settings_Serialize as Settings } from "@/bindings";
import { Ripple } from "@/components/Ripple";
import { SettingRow, SettingsGroup } from "@/components/SettingControls";
import { cn } from "@/lib/utils";
import { t } from "@/lib/strings";
import { useSettingsStore } from "@/stores/settings";

/**
 * 预设管的设置：外观、主窗口、输出设备三页中除主题、字体、强调色、圆角以外的样式（2026-12-11 用户决定），
 * 常用设备列表也不动。四档的取值由用户在界面上调好后读出（2026-12-11）。
 */
type Preset = Pick<
  Settings,
  | "fontScale"
  | "density"
  | "windowWidth"
  | "windowMinHeightPercent"
  | "windowMaxHeightPercent"
  | "sliderStyle"
  | "sliderTrack"
  | "sliderFollowCorners"
  | "sliderPressMorph"
  | "textOverflow"
  | "showTitle"
  | "showSceneButton"
  | "showGroupButton"
  | "showPinButton"
  | "showSettingsButton"
  | "panelDrag"
  | "showMasterTitle"
  | "masterAtBottom"
  | "showAppNames"
  | "showPlayingIcon"
  | "showAppInfo"
  | "appsReversed"
  | "outputRow"
  | "outputButtonStyle"
  | "outputButtonName"
  | "outputButtonIcon"
  | "outputMoreButton"
>;

/** 四档相同的部分；“标准”即默认值。 */
const COMMON = {
  fontScale: 100,
  density: "standard",
  windowMinHeightPercent: 0,
  windowMaxHeightPercent: 80,
  sliderStyle: "capsule",
  sliderTrack: "standard",
  sliderFollowCorners: true,
  sliderPressMorph: true,
  textOverflow: "marquee",
  panelDrag: "pinned",
  masterAtBottom: true,
  appsReversed: true,
  outputButtonStyle: "light",
  outputButtonName: true,
  outputButtonIcon: true,
  outputMoreButton: true,
} satisfies Partial<Preset>;

const PRESETS: { label: string; hint: string; note?: string; values: Preset }[] = [
  {
    label: t.presets.minimal,
    hint: t.presets.minimalHint,
    note: t.presets.minimalNote,
    values: {
      ...COMMON,
      windowWidth: 280,
      showTitle: false,
      showSceneButton: false,
      showGroupButton: false,
      showPinButton: false,
      showSettingsButton: false,
      showMasterTitle: false,
      showAppNames: false,
      showPlayingIcon: false,
      showAppInfo: false,
      outputRow: "hidden",
    },
  },
  {
    label: t.presets.simple,
    hint: t.presets.simpleHint,
    values: {
      ...COMMON,
      windowWidth: 320,
      showTitle: true,
      showSceneButton: false,
      showGroupButton: false,
      showPinButton: false,
      showSettingsButton: true,
      showMasterTitle: true,
      showAppNames: false,
      showPlayingIcon: false,
      showAppInfo: false,
      outputRow: "name",
    },
  },
  {
    label: t.presets.standard,
    hint: t.presets.standardHint,
    values: {
      ...COMMON,
      windowWidth: 340,
      showTitle: true,
      showSceneButton: false,
      showGroupButton: false,
      showPinButton: true,
      showSettingsButton: true,
      showMasterTitle: true,
      showAppNames: true,
      showPlayingIcon: true,
      showAppInfo: false,
      outputRow: "name",
    },
  },
  {
    label: t.presets.detailed,
    hint: t.presets.detailedHint,
    values: {
      ...COMMON,
      windowWidth: 340,
      showTitle: true,
      showSceneButton: true,
      showGroupButton: true,
      showPinButton: true,
      showSettingsButton: true,
      showMasterTitle: true,
      showAppNames: true,
      showPlayingIcon: true,
      showAppInfo: true,
      outputRow: "name",
    },
  },
];
const PRESET_KEYS = Object.keys(PRESETS[0]!.values) as (keyof Preset)[];

/** 当前设置正好是哪一档预设（名称），都不是时为 `null`（快速入门“完成”一步的汇总）。 */
export const presetName = (s: Settings) =>
  PRESETS.find(({ values }) => PRESET_KEYS.every((k) => s[k] === values[k]))?.label ?? null;

/**
 * 预设（快速入门“主窗口样式”一步和设置“外观”页顶部）：点一档一次保存。当前设置正好是某一档时，
 * 那一档显示为选中；细调过就都不选中。
 */
export function PresetSetting() {
  const settings = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);
  if (!settings) return null;

  const apply = (values: Preset) => {
    // 与设置页相同：隐藏后无法再取消定住，先恢复为自动隐藏。
    if (!values.showPinButton) void commands.setPinMode("normal");
    void save(values);
  };

  return (
    <SettingsGroup>
      <SettingRow
        icon={WandSparkles}
        title={t.presets.title}
        description={t.presets.description}
        below={
          <div role="group" aria-label={t.presets.title} className="grid grid-cols-2 gap-2">
            {PRESETS.map(({ label, hint, note, values }) => {
              const on = PRESET_KEYS.every((k) => settings[k] === values[k]);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => apply(values)}
                  className={cn(
                    "relative isolate flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left motion-safe:transition-colors",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    on ? "border-primary bg-primary/10" : "border-border hover:bg-accent",
                  )}
                >
                  <Ripple />
                  <span className="text-sm font-medium">{label}</span>
                  <span className="text-xs leading-relaxed text-muted-foreground">{hint}</span>
                  {note && <span className="text-11 leading-relaxed text-muted-foreground">{note}</span>}
                </button>
              );
            })}
          </div>
        }
      />
    </SettingsGroup>
  );
}
