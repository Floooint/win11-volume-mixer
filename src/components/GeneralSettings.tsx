import { Bell, TrendingUp, Volume2 } from "lucide-react";
import { WheelModifierSettings } from "@/components/ShortcutSettings";
import {
  AutostartSetting,
  BackgroundMuteSetting,
  presets,
  UpdateCheckSetting,
  useSettingKeys,
  WheelFeedbackSetting,
  WheelOsdSetting,
  WheelStepSetting,
} from "@/components/SharedSettings";
import {
  NumberInput,
  PresetSlider,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { t } from "@/lib/strings";

/** 与后端 `VOLUME_FADE_MS_RANGE` 保持一致。 */
const MIN_VOLUME_FADE_MS = 100;
const MAX_VOLUME_FADE_MS = 1000;
const VOLUME_FADE_PRESETS = presets([100, 300, 500, 1000]);

/** 设置“常规”页：启动、声音、滚轮和快捷键。 */
export function GeneralSettings() {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <>
      <SettingsGroup label={t.settings.groups.startup}>
        <AutostartSetting />
        <UpdateCheckSetting />
      </SettingsGroup>
      <SettingsGroup label={t.settings.groups.sound}>
        <SettingRow
          icon={Bell}
          title={t.settings.volumeFeedback}
          isDefault={isDefault("volumeFeedback")}
          onReset={() => reset("volumeFeedback")}
        >
          <Switch
            label={t.settings.volumeFeedback}
            checked={s.volumeFeedback}
            onChange={(volumeFeedback) => save({ volumeFeedback })}
          />
        </SettingRow>
        <SettingRow
          icon={Volume2}
          title={t.settings.unmuteOnVolumeChange}
          isDefault={isDefault("unmuteOnVolumeChange")}
          onReset={() => reset("unmuteOnVolumeChange")}
        >
          <Switch
            label={t.settings.unmuteOnVolumeChange}
            checked={s.unmuteOnVolumeChange}
            onChange={(unmuteOnVolumeChange) => save({ unmuteOnVolumeChange })}
          />
        </SettingRow>
        <SettingRow
          icon={TrendingUp}
          title={t.settings.volumeFade}
          description={t.settings.volumeFadeDescription}
          isDefault={isDefault("volumeFade")}
          onReset={() => reset("volumeFade")}
          subOpen={s.volumeFade}
          sub={
            <SubSettings>
              <SettingRow
                title={t.settings.volumeFadeMs}
                isDefault={isDefault("volumeFadeMs")}
                onReset={() => reset("volumeFadeMs")}
                below={
                  <PresetSlider
                    label={t.settings.volumeFadeMsLabel}
                    value={s.volumeFadeMs}
                    presets={VOLUME_FADE_PRESETS}
                    onChange={(volumeFadeMs) => volumeFadeMs !== null && save({ volumeFadeMs })}
                  />
                }
              >
                <span className="flex items-center gap-1.5">
                  <NumberInput
                    label={t.settings.volumeFadeMsLabel}
                    value={s.volumeFadeMs}
                    min={MIN_VOLUME_FADE_MS}
                    max={MAX_VOLUME_FADE_MS}
                    step={50}
                    onCommit={(volumeFadeMs) => volumeFadeMs !== null && save({ volumeFadeMs })}
                  />
                  {t.common.milliseconds}
                </span>
              </SettingRow>
            </SubSettings>
          }
        >
          <Switch
            label={t.settings.volumeFade}
            checked={s.volumeFade}
            onChange={(volumeFade) => save({ volumeFade })}
          />
        </SettingRow>
        {/* 不放进“增幅与减小”页：那页是增幅器和音量减小这个 Beta 模块。 */}
        <BackgroundMuteSetting />
      </SettingsGroup>
      {/* 也管音量快捷键和“按住键 + 滚轮”，所以不放在“托盘与任务栏”。 */}
      <SettingsGroup label={t.settings.groups.wheelAndShortcuts}>
        <WheelStepSetting />
        <WheelOsdSetting />
        <WheelFeedbackSetting />
        <WheelModifierSettings only="wheelModifierMaster" />
      </SettingsGroup>
    </>
  );
}
