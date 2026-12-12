import type { AppAudio, Scene } from "@/bindings";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { OverflowText } from "@/components/OverflowText";
import { menuData } from "@/lib/context-menu";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { RenameField, type Renaming } from "@/components/RenameField";

/** 场景中正在运行的应用，音量都与场景一致时视为“当前场景”。音量按百分比取整比较。 */
function sceneState(scene: Scene, apps: AppAudio[]): { running: number; current: boolean } {
  let running = 0;
  let current = true;
  for (const saved of scene.apps) {
    const app = apps.find((a) => a.appId === saved.appId);
    if (!app) continue;
    running++;
    const same =
      Math.round(app.volume.volume * 100) === Math.round(saved.volume * 100) &&
      app.volume.muted === saved.muted;
    if (!same) current = false;
  }
  return { running, current: running > 0 && current };
}

/**
 * 场景栏：每个场景一个按钮，点击即把场景中正在运行的应用调到保存的音量。
 * 与当前音量一致的场景高亮；场景中的应用都没在运行时按钮变灰。右键可覆盖、重命名、删除。
 */
export function ScenesBar({
  scenes,
  apps,
  aliases,
  renaming,
  onRenameDone,
  onApply,
}: {
  scenes: Scene[];
  apps: AppAudio[];
  aliases: Map<string, string>;
  renaming: Renaming | null;
  onRenameDone: (name: string | null) => void;
  onApply: (scene: Scene) => void;
}) {
  return (
    <div role="toolbar" aria-label={t.main.scenes} className="flex flex-wrap gap-1.5 px-3 pb-2">
      {scenes.map((scene) => {
        if (renaming?.kind === "scene" && renaming.id === scene.id) {
          return (
            <RenameField
              key={scene.id}
              label={t.main.sceneName}
              initial={scene.name}
              onDone={onRenameDone}
              className="h-7 w-32 py-0 text-xs"
            />
          );
        }
        const { running, current } = sceneState(scene, apps);
        // 第一行是场景全名：按钮里的名称放不下时会被截断或滚动。
        const summary = [
          scene.name,
          ...scene.apps.map((a) => {
            const volume = a.muted ? t.common.mute : `${Math.round(a.volume * 100)}%`;
            return fmt(t.main.sceneApp, { name: aliases.get(a.appId) ?? a.name, volume });
          }),
        ].join("\n");
        return (
          // 不用 disabled：禁用的按钮收不到右键，就无法删除应用都没在运行的场景。
          <Tooltip
            key={scene.id}
            content={running === 0 ? `${summary}\n\n${t.main.sceneNoneRunning}` : summary}
          >
            <button
              type="button"
              aria-pressed={current}
              aria-disabled={running === 0}
              onClick={() => running > 0 && onApply(scene)}
              data-menu={menuData([
                { label: t.main.sceneOverwrite, action: `scene-overwrite:${scene.id}` },
                { label: t.common.rename, action: `scene-rename:${scene.id}` },
                { separator: true },
                { label: t.main.deleteScene, action: `scene-delete:${scene.id}` },
              ])}
              className={cn(
                "relative isolate h-7 max-w-40 rounded-pill border px-3 text-xs transition-colors",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                current
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card hover:bg-accent",
                running === 0 && "opacity-50",
              )}
            >
              <Ripple />
              <OverflowText title={null}>{scene.name}</OverflowText>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
