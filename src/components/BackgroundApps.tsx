import { X } from "lucide-react";
import type { BackgroundAction } from "@/bindings";
import { AddAppPicker, avatarOf, useAppCandidates } from "@/components/AmpSettings";
import { AppAvatar } from "@/components/AppAvatar";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { NotchSlider, type SelectOption } from "@/components/SettingControls";
import { fmt, t } from "@/lib/strings";
import { useSettingsStore } from "@/stores/settings";

const ACTIONS: SelectOption<BackgroundAction>[] = [
  { value: "mute", label: t.background.actions.mute },
  { value: "lower", label: t.background.actions.lower },
];

/**
 * 设置“常规 › 声音”里后台静音的应用名单（放在开关子设置的 `below` 里）：每个应用选切到后台时静音还是调低，
 * 下面是“+ 加入应用”。规则见 src-tauri/src/audio/background.rs。
 */
export function BackgroundApps() {
  const settings = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);
  const addBackgroundApp = useSettingsStore((s) => s.addBackgroundApp);
  const removeBackgroundApp = useSettingsStore((s) => s.removeBackgroundApp);
  const known = useAppCandidates();
  if (!settings || !known) return null;
  const { own, candidates, runningIds, icons, nameOf } = known;
  const apps = settings.backgroundApps;
  const listed = new Set(apps.map((a) => a.appId));
  // 本程序、系统声音（没有窗口，一直算后台）和以 PID 标识的应用不能加入。
  const addable = [...candidates.values()].filter(
    (c) =>
      !listed.has(c.appId) && c.appId !== own && c.appId !== "system" && !c.appId.startsWith("pid:"),
  );
  const setAction = (appId: string, action: BackgroundAction) =>
    void save({ backgroundApps: apps.map((a) => (a.appId === appId ? { ...a, action } : a)) });

  return (
    <div className="flex flex-col gap-2">
      {apps.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t.background.appsEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {apps.map((app) => {
            const name = nameOf(app.appId) ?? app.name;
            const icon = icons.get(app.appId) ?? null;
            return (
              <li key={app.appId} className="flex items-center gap-2.5">
                <AppAvatar key={icon ?? ""} app={avatarOf(app.appId, name, icon)} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <OverflowText className="text-sm">{name}</OverflowText>
                  {!runningIds.has(app.appId) && (
                    <span className="text-xs text-muted-foreground">{t.amp.notRunning}</span>
                  )}
                </div>
                <NotchSlider
                  label={fmt(t.background.actionLabel, { name })}
                  value={app.action}
                  options={ACTIONS}
                  onChange={(action) => setAction(app.appId, action)}
                />
                <IconButton
                  label={`${t.background.remove}：${name}`}
                  onClick={() => void removeBackgroundApp(app.appId)}
                  className="size-6"
                >
                  <X size={13} />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      <AddAppPicker candidates={addable} onAdd={(app) => void addBackgroundApp(app)} />
    </div>
  );
}
