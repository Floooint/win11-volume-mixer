import {
  AppWindow,
  type LucideIcon,
  Settings as SettingsIcon,
  Speaker,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type ShortcutAction, type ShortcutError } from "@/bindings";
import { SettingRow, ShortcutInput } from "@/components/SettingControls";
import { useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";

type ShortcutKey =
  | "shortcutToggleWindow"
  | "shortcutOpenSettings"
  | "shortcutNextOutput"
  | "shortcutVolumeUp"
  | "shortcutVolumeDown"
  | "shortcutToggleMute";

const SHORTCUTS: { key: ShortcutKey; action: ShortcutAction; title: string; icon: LucideIcon; help?: string }[] = [
  {
    key: "shortcutToggleWindow",
    action: "toggleWindow",
    title: t.settings.toggleWindow,
    icon: AppWindow,
  },
  {
    key: "shortcutOpenSettings",
    action: "openSettings",
    title: t.settings.openSettings,
    icon: SettingsIcon,
  },
  {
    key: "shortcutNextOutput",
    action: "nextOutput",
    title: t.common.nextFavoriteOutput,
    icon: Speaker,
    help: t.settings.nextFavoriteOutputHelp,
  },
  {
    key: "shortcutVolumeUp",
    action: "volumeUp",
    title: t.settings.volumeUp,
    icon: Volume2,
    help: t.settings.volumeShortcutHelp,
  },
  {
    key: "shortcutVolumeDown",
    action: "volumeDown",
    title: t.settings.volumeDown,
    icon: Volume1,
    help: t.settings.volumeShortcutHelp,
  },
  {
    key: "shortcutToggleMute",
    action: "toggleMute",
    title: t.settings.toggleMute,
    icon: VolumeX,
    help: t.settings.toggleMuteHelp,
  },
];

/**
 * 全局快捷键：各项分别设置，默认都不设置。注册失败（被占用）的显示原因。
 * `hideNextOutput`：不显示“切换到下一个常用设备”（快速入门中还没设置常用设备，这一项只会置灰）。
 */
export function ShortcutSettings({ hideNextOutput = false }: { hideNextOutput?: boolean }) {
  const settings = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);
  const [errors, setErrors] = useState<ShortcutError[]>([]);
  const refreshErrors = () => void commands.getShortcutErrors().then(setErrors);
  useEffect(refreshErrors, []);

  if (!settings) return null;
  const quickSwitch = settings.outputQuickSwitch && settings.favoriteOutputs.length > 0;
  const shown = SHORTCUTS.filter(({ action }) => !(hideNextOutput && action === "nextOutput"));

  return (
    <>
      {shown.map(({ key, action, title, icon, help }) => {
        const error = errors.find((e) => e.action === action)?.message;
        return (
          <SettingRow
            key={key}
            icon={icon}
            title={title}
            help={help}
            disabled={
              action === "nextOutput" && !quickSwitch ? t.settings.nextFavoriteOutputDisabled : undefined
            }
            below={error && <p className="text-xs text-destructive">{error}</p>}
          >
            <ShortcutInput
              label={title}
              value={settings[key]}
              onChange={(shortcut) => {
                const used = SHORTCUTS.find(
                  (other) => other.key !== key && shortcut !== null && settings[other.key] === shortcut,
                );
                if (used) return fmt(t.settings.shortcutUsed, { title: used.title });
                // 保存后后端重新注册，再读取结果（录入结束时恢复快捷键也会重新注册，稍后再读一次）。
                void save({ [key]: shortcut }).then(() => setTimeout(refreshErrors, 100));
                return null;
              }}
            />
          </SettingRow>
        );
      })}
    </>
  );
}
