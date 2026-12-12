import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpFromLine,
  ChevronsUp,
  CircleOff,
  MonitorPlay,
  Move,
  MoveVertical,
  Play,
  ShieldCheck,
  Sparkles,
  WandSparkles,
} from "lucide-react";
import {
  commands,
  type MotionLevel,
  type PopupDirection,
  type PopupSpeed,
  type PopupStyle,
} from "@/bindings";
import { IconButton } from "@/components/IconButton";
import { presets, useSettingKeys } from "@/components/SharedSettings";
import {
  NotchSlider,
  NumberInput,
  type PresetOption,
  PresetSlider,
  Select,
  type SelectOption,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { fmt, t } from "@/lib/strings";

const POPUP_DIRECTIONS: SelectOption<PopupDirection>[] = [
  { value: "auto", label: t.settings.popupDirections.auto, icon: WandSparkles },
  { value: "fromBottom", label: t.settings.popupDirections.fromBottom, icon: ArrowUp },
  { value: "fromTop", label: t.settings.popupDirections.fromTop, icon: ArrowDown },
  { value: "fromLeft", label: t.settings.popupDirections.fromLeft, icon: ArrowRight },
  { value: "fromRight", label: t.settings.popupDirections.fromRight, icon: ArrowLeft },
];

const POPUP_STYLES: SelectOption<PopupStyle>[] = [
  { value: "slide", label: t.settings.popupStyles.slide, icon: ChevronsUp },
  { value: "slideFromEdge", label: t.settings.popupStyles.slideFromEdge, icon: ArrowUpFromLine },
  { value: "none", label: t.settings.popupStyles.none, icon: CircleOff },
];

/** 档位滑块从左到右由慢到快。 */
const POPUP_SPEEDS: SelectOption<PopupSpeed>[] = [
  { value: "slow", label: t.settings.popupSpeeds.slow },
  { value: "normal", label: t.settings.popupSpeeds.normal },
  { value: "fast", label: t.settings.popupSpeeds.fast },
];

/** 档位滑块从左到右由少到多。 */
const MOTIONS: SelectOption<MotionLevel>[] = [
  { value: "off", label: t.settings.motions.off },
  { value: "reduced", label: t.settings.motions.reduced },
  { value: "full", label: t.settings.motions.full },
];

/** 与后端 `animation::FPS_RANGE` 保持一致。 */
const MIN_FPS = 30;
const MAX_FPS = 240;
const FPS_PRESETS: PresetOption[] = [
  { value: null, label: t.settings.followScreen },
  ...presets([30, 60, 120, 144, 240]),
];

/** 设置“动画”页：弹出动画、动效和帧率。`refreshRate`：屏幕刷新率，读不到时为 `null`。 */
export function AnimationSettings({ refreshRate }: { refreshRate: number | null }) {
  const { s, save, isDefault, reset } = useSettingKeys();
  /** 改弹出动画的设置：保存后让主窗口按新设置收起再弹出一次。 */
  const savePopup = (patch: Parameters<typeof save>[0]) =>
    void save(patch).then((ok) => {
      if (ok) void commands.previewPopup();
    });
  if (!s) return null;
  return (
    <>
      <SettingsGroup label={t.settings.groups.popup}>
        <SettingRow icon={MonitorPlay} title={t.settings.popupPreview} description={t.settings.popupPreviewDesc}>
          <IconButton label={t.settings.popupPreviewPlay} onClick={() => void commands.previewPopup()} className="size-8">
            <Play size={16} />
          </IconButton>
        </SettingRow>
        <SettingRow
          icon={Move}
          title={t.settings.popupDirection}
          isDefault={isDefault("popupDirection")}
          onReset={() => reset("popupDirection")}
        >
          <Select
            label={t.settings.popupDirection}
            value={s.popupDirection}
            options={POPUP_DIRECTIONS}
            onChange={(popupDirection) => savePopup({ popupDirection })}
          />
        </SettingRow>
        <SettingRow
          icon={Sparkles}
          title={t.settings.popupStyle}
          isDefault={isDefault("popupStyle")}
          onReset={() => reset("popupStyle")}
          sub={
            s.popupStyle !== "none" && (
              <SubSettings>
                <SettingRow
                  title={t.settings.popupSpeed}
                  isDefault={isDefault("popupSpeed")}
                  onReset={() => reset("popupSpeed")}
                >
                  <NotchSlider
                    label={t.settings.popupSpeed}
                    value={s.popupSpeed}
                    options={POPUP_SPEEDS}
                    onChange={(popupSpeed) => savePopup({ popupSpeed })}
                  />
                </SettingRow>
              </SubSettings>
            )
          }
        >
          <Select
            label={t.settings.popupStyle}
            value={s.popupStyle}
            options={POPUP_STYLES}
            onChange={(popupStyle) => savePopup({ popupStyle })}
          />
        </SettingRow>
        <SettingRow
          icon={ShieldCheck}
          title={t.settings.popupGuard}
          help={t.settings.popupGuardHelp}
          isDefault={isDefault("popupGuard")}
          onReset={() => reset("popupGuard")}
        >
          <Switch
            label={t.settings.popupGuard}
            checked={s.popupGuard}
            onChange={(popupGuard) => save({ popupGuard })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label={t.settings.groups.motionFps}>
        <SettingRow
          icon={MoveVertical}
          title={t.settings.bounce}
          isDefault={isDefault("bounce")}
          onReset={() => reset("bounce")}
        >
          <Switch
            label={t.settings.bounce}
            checked={s.bounce}
            onChange={(bounce) => save({ bounce })}
          />
        </SettingRow>
        <SettingRow
          icon={WandSparkles}
          title={t.settings.motion}
          help={t.settings.motionHelp}
          isDefault={isDefault("motion")}
          onReset={() => reset("motion")}
        >
          <NotchSlider
            label={t.settings.motion}
            value={s.motion}
            options={MOTIONS}
            onChange={(motion) => save({ motion })}
          />
        </SettingRow>
        <SettingRow
          icon={Activity}
          title={t.settings.animationFps}
          help={
            t.settings.animationFpsHelp +
            (refreshRate ? fmt(t.settings.animationFpsCurrent, { rate: refreshRate }) : "")
          }
          isDefault={isDefault("animationFps")}
          onReset={() => reset("animationFps")}
          below={
            <PresetSlider
              label={t.settings.animationFpsLabel}
              value={s.animationFps}
              presets={FPS_PRESETS}
              onChange={(animationFps) => save({ animationFps })}
            />
          }
        >
          <span className="flex items-center gap-1.5">
            {s.animationFps === null && (
              <span className="text-xs text-muted-foreground">{t.settings.followScreen}</span>
            )}
            <NumberInput
              label={t.settings.animationFpsLabel}
              value={s.animationFps}
              min={MIN_FPS}
              max={MAX_FPS}
              step={1}
              optional
              placeholder={refreshRate ? String(refreshRate) : t.settings.auto}
              onCommit={(animationFps) => save({ animationFps })}
            />
            {t.common.frames}
          </span>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
