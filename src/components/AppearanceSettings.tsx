import { Ellipsis, FoldVertical, GitCommitHorizontal, Type, UnfoldVertical } from "lucide-react";
import type { TrackThickness, FontMode, TextOverflow } from "@/bindings";
import { OverflowText } from "@/components/OverflowText";
import { SliderStylePreview } from "@/components/SettingPreviews";
import { PresetSetting } from "@/components/PresetSetting";
import {
  CornersSetting,
  DensitySetting,
  FontScaleSetting,
  PERCENT_STEP,
  SizeSetting,
  ThemeSetting,
  useSettingKeys,
  WidthSetting,
} from "@/components/SharedSettings";
import {
  NotchSlider,
  type SelectOption,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { useSettingsStore } from "@/stores/settings";
import { t } from "@/lib/strings";
import { AccentSetting } from "@/components/ColorSettings";

const FONTS: SelectOption<FontMode>[] = [
  { value: "bundled", label: t.settings.fonts.bundled },
  { value: "system", label: t.settings.fonts.system },
];

const TEXT_OVERFLOWS: SelectOption<TextOverflow>[] = [
  { value: "marquee", label: t.settings.textOverflows.marquee },
  { value: "ellipsis", label: t.settings.textOverflows.ellipsis },
];

/** 档位滑块从左到右由细到粗。 */
const SLIDER_TRACKS: SelectOption<TrackThickness>[] = [
  { value: "thin", label: t.settings.sliderTracks.thin },
  { value: "standard", label: t.settings.sliderTracks.standard },
  { value: "thick", label: t.settings.sliderTracks.thick },
];

/**
 * 与后端 `config::MIN_HEIGHT_PERCENT_RANGE`、`MAX_HEIGHT_PERCENT_RANGE` 保持一致：
 * 最小高度、最大高度占屏幕高度的百分比。
 */
const MIN_HEIGHT_PERCENT_RANGE = [0, 100] as const;
const MAX_HEIGHT_PERCENT_RANGE = [20, 100] as const;

/** 设置“外观”页：预设、颜色、形状和尺寸、滑块和文字。 */
export function AppearanceSettings() {
  const { s, defaults, save, isDefault, reset } = useSettingKeys();
  const preview = useSettingsStore((s) => s.preview);
  if (!s) return null;
  return (
    <>
      <PresetSetting />
      <SettingsGroup label={t.settings.groups.colors}>
        <ThemeSetting />
        <SettingRow
          icon={Type}
          title={t.settings.font}
          isDefault={isDefault("font")}
          onReset={() => reset("font")}
        >
          <NotchSlider
            label={t.settings.font}
            value={s.font}
            options={FONTS}
            onChange={(font) => save({ font })}
          />
        </SettingRow>
        <AccentSetting
          value={s.accent}
          isDefault={isDefault("accent")}
          onReset={() => reset("accent")}
          onChange={(accent) => save({ accent })}
          onPreview={(accent) => preview({ accent })}
        />
      </SettingsGroup>
      <SettingsGroup label={t.settings.groups.shape}>
        <CornersSetting />
        <FontScaleSetting />
        <DensitySetting />
        <WidthSetting
          value={s.windowWidth}
          defaultValue={defaults?.windowWidth}
          onCommit={(windowWidth) => save({ windowWidth })}
        />
        <SizeSetting
          icon={FoldVertical}
          title={t.settings.windowMinHeight}
          help={t.settings.windowMinHeightHelp}
          value={s.windowMinHeightPercent}
          defaultValue={defaults?.windowMinHeightPercent}
          min={MIN_HEIGHT_PERCENT_RANGE[0]}
          max={MIN_HEIGHT_PERCENT_RANGE[1]}
          step={PERCENT_STEP}
          unit="%"
          onCommit={(windowMinHeightPercent) => save({ windowMinHeightPercent })}
        />
        <SizeSetting
          icon={UnfoldVertical}
          title={t.settings.windowMaxHeight}
          help={t.settings.windowMaxHeightHelp}
          value={s.windowMaxHeightPercent}
          defaultValue={defaults?.windowMaxHeightPercent}
          min={MAX_HEIGHT_PERCENT_RANGE[0]}
          max={MAX_HEIGHT_PERCENT_RANGE[1]}
          step={PERCENT_STEP}
          unit="%"
          onCommit={(windowMaxHeightPercent) => save({ windowMaxHeightPercent })}
        />
      </SettingsGroup>
      <SettingsGroup label={t.settings.groups.sliderText}>
        <SettingRow
          icon={GitCommitHorizontal}
          title={t.settings.sliderStyle}
          isDefault={isDefault("sliderStyle")}
          onReset={() => reset("sliderStyle")}
          sub={
            <SubSettings>
              <SettingRow
                title={t.settings.sliderTrack}
                isDefault={isDefault("sliderTrack")}
                onReset={() => reset("sliderTrack")}
              >
                <NotchSlider
                  label={t.settings.sliderTrack}
                  value={s.sliderTrack}
                  options={SLIDER_TRACKS}
                  onChange={(sliderTrack) => save({ sliderTrack })}
                />
              </SettingRow>
              {s.sliderStyle === "capsule" && (
                <SettingRow
                  title={t.settings.sliderFollowCorners}
                  help={t.settings.sliderFollowCornersHelp}
                  isDefault={isDefault("sliderFollowCorners")}
                  onReset={() => reset("sliderFollowCorners")}
                >
                  <Switch
                    label={t.settings.sliderFollowCorners}
                    checked={s.sliderFollowCorners}
                    onChange={(sliderFollowCorners) => save({ sliderFollowCorners })}
                  />
                </SettingRow>
              )}
              <SettingRow
                title={t.settings.sliderPressMorph}
                help={t.settings.sliderPressMorphHelp}
                isDefault={isDefault("sliderPressMorph")}
                onReset={() => reset("sliderPressMorph")}
              >
                <Switch
                  label={t.settings.sliderPressMorph}
                  checked={s.sliderPressMorph}
                  onChange={(sliderPressMorph) => save({ sliderPressMorph })}
                />
              </SettingRow>
            </SubSettings>
          }
          below={
            <SliderStylePreview
              value={s.sliderStyle}
              followCorners={s.sliderFollowCorners}
              onChange={(sliderStyle) => save({ sliderStyle })}
            />
          }
        />
        <SettingRow
          icon={Ellipsis}
          title={t.settings.textOverflow}
          isDefault={isDefault("textOverflow")}
          onReset={() => reset("textOverflow")}
          below={
            <div className="flex items-center gap-3">
              <span className="flex-1 text-xs leading-relaxed text-muted-foreground">
                {t.settings.textOverflowNote}
              </span>
              <div className="w-44 shrink-0 rounded-md border border-border bg-background/60 px-2 py-1">
                <OverflowText className="text-sm">{t.settings.textOverflowSample}</OverflowText>
              </div>
            </div>
          }
        >
          <NotchSlider
            label={t.settings.textOverflow}
            value={s.textOverflow}
            options={TEXT_OVERFLOWS}
            onChange={(textOverflow) => save({ textOverflow })}
          />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
