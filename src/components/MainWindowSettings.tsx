import { CircleOff, Hand, Pin } from "lucide-react";
import type { PanelDrag } from "@/bindings";
import {
  AppCardSetting,
  AppsReversedSetting,
  MasterAtBottomSetting,
  MasterCardSetting,
  TitleBarCardSetting,
  useSettingKeys,
} from "@/components/SharedSettings";
import {
  NotchSlider,
  type SelectOption,
  SettingRow,
  SettingsGroup,
} from "@/components/SettingControls";
import { t } from "@/lib/strings";

const PANEL_DRAGS: SelectOption<PanelDrag>[] = [
  { value: "never", label: t.settings.panelDrags.never, icon: CircleOff },
  { value: "pinned", label: t.settings.panelDrags.pinned, icon: Pin },
  { value: "always", label: t.settings.panelDrags.always, icon: Hand },
];

/** 设置“主窗口”页：标题栏、总音量、应用。`onOpenOutputs`：总音量示例里跳转到输出设备页。 */
export function MainWindowSettings({ onOpenOutputs }: { onOpenOutputs: () => void }) {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <>
      <SettingsGroup label={t.settings.groups.titleBar}>
        <TitleBarCardSetting />
        <SettingRow
          icon={Hand}
          title={t.settings.panelDrag}
          help={t.settings.panelDragHelp}
          isDefault={isDefault("panelDrag")}
          onReset={() => reset("panelDrag")}
        >
          <NotchSlider
            label={t.settings.panelDrag}
            value={s.panelDrag}
            options={PANEL_DRAGS}
            onChange={(panelDrag) => save({ panelDrag })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label={t.common.masterVolume}>
        <MasterCardSetting onOpenOutputs={onOpenOutputs} />
        <MasterAtBottomSetting />
      </SettingsGroup>
      <SettingsGroup label={t.settings.pages.apps}>
        <AppCardSetting />
        <AppsReversedSetting />
      </SettingsGroup>
    </>
  );
}
