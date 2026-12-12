import { Eye, EyeOff, FolderClosed, Pencil, Pin, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type AppAudio, commands } from "@/bindings";
import { AppAvatar } from "@/components/AppAvatar";
import { IconButton } from "@/components/IconButton";
import { RenameInput } from "@/components/OutputSettings";
import { OverflowText } from "@/components/OverflowText";
import { Ripple } from "@/components/Ripple";
import {
  closeAppDetails,
  closeAppDetailsOnPointerDown,
  toggleAppDetails,
  toggleAppDetailsByKey,
} from "@/lib/app-details";
import { menuData, onMenuAction } from "@/lib/context-menu";
import { formatLastSeen } from "@/lib/time";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { useAudioStore } from "@/stores/audio";
import { useSettingsStore } from "@/stores/settings";
import { useUndoStore } from "@/stores/undo";

/** 与后端 `config::MAX_SEEN_APPS` 一致。 */
const MAX_SEEN_APPS = 50;

/** 右键菜单“删除这条记录”的动作前缀，后面接应用标识。 */
const REMOVE_RECORD = "remove-record:";

/** 列表中的一个应用。没在运行时 `app` 由记录拼出，其中的音量没有意义，不显示。 */
type Entry = { app: AppAudio; running: boolean; lastSeen: number | null };

type Filter = "all" | "running" | "pinned" | "hidden" | "renamed";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: t.settings.appList.all },
  { key: "running", label: t.settings.appList.running },
  { key: "pinned", label: t.settings.appList.pinned },
  { key: "hidden", label: t.settings.appList.hidden },
  { key: "renamed", label: t.settings.appList.renamed },
];

/** 以 PID 标识的应用（打不开进程）进程重启后标识会变，不能置顶、隐藏、重命名。 */
const canRemember = (appId: string) => !appId.startsWith("pid:");

/** 没在运行的应用，只有记下的信息。音量没有记录，填一个不会显示的值。 */
function stoppedApp(info: Pick<AppAudio, "appId" | "name"> & Partial<AppAudio>): AppAudio {
  return {
    icon: null,
    processName: null,
    exePath: null,
    ...info,
    volume: { volume: 1, muted: false },
    active: false,
    sessions: [],
    otherOutputs: [],
    boostFailed: false,
    background: false,
  };
}

/**
 * 设置页“应用”：用过声音的应用，正在运行的在前（按名称排），其余按上次出现的时间排列（后端自动记录，
 * 见 src-tauri/src/app_history.rs）。点击应用在设置窗口旁显示详情，右侧按钮置顶、隐藏、重命名。
 * 没在运行的应用也能设置，下次它出现在主窗口时生效。
 */
export function AppsSettings() {
  const snapshotApps = useAudioStore((s) => s.snapshot?.apps);
  const settings = useSettingsStore((s) => s.settings);
  const pinApp = useSettingsStore((s) => s.pinApp);
  const unpinApp = useSettingsStore((s) => s.unpinApp);
  const hideApp = useSettingsStore((s) => s.hideApp);
  const unhideApp = useSettingsStore((s) => s.unhideApp);
  const renameApp = useSettingsStore((s) => s.renameApp);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  /** 正在重命名的应用，以及开始重命名时它在列表中的位置。 */
  const [renaming, setRenaming] = useState<{ entry: Entry; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // 点击列表以外的位置、滚动或离开这一页时收起详情浮窗。
  useEffect(() => {
    const scroller = rootRef.current?.closest(".scroll-area");
    document.addEventListener("pointerdown", closeAppDetailsOnPointerDown, true);
    scroller?.addEventListener("scroll", closeAppDetails, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", closeAppDetailsOnPointerDown, true);
      scroller?.removeEventListener("scroll", closeAppDetails);
      closeAppDetails();
    };
  }, []);

  // 右键菜单“删除这条记录”（菜单项见 `AppEntry`）。设置窗口中只有这里注册右键动作。
  useEffect(
    () =>
      onMenuAction((action) => {
        const appId = action.startsWith(REMOVE_RECORD) ? action.slice(REMOVE_RECORD.length) : null;
        if (appId === null) return;
        // 浮窗可能正显示这条记录，删除后内容就过时了。
        closeAppDetails();
        const saved = useSettingsStore.getState().settings?.seenApps.find((a) => a.appId === appId);
        void commands.removeAppHistory(appId).then((result) => {
          setError(result.status === "error" ? result.error.message : null);
          if (result.status === "ok" && saved) {
            // 放回时与现有记录合并，删除后又新记下的不受影响。
            useUndoStore.getState().show(fmt(t.undo.appRecordRemoved, { name: saved.name }), async () => {
              const restored = await commands.restoreHistory([saved], []);
              if (restored.status === "error") setError(restored.error.message);
            });
          }
        });
      }),
    [],
  );

  if (!settings) return null;
  const pinned = new Set(settings.pinnedApps.map((a) => a.appId));
  const hidden = new Set(settings.hiddenApps.map((a) => a.appId));
  const grouped = new Set(settings.groups.flatMap((g) => g.apps.map((a) => a.appId)));
  const aliases = new Map(settings.appAliases.map((a) => [a.appId, a.alias]));

  // 正在运行的（按显示名称排）→ 记录（新的在前）→ 只设置过、没有记录的。
  // 运行中的不沿用后端“正在播放在前”的顺序：应用开始或停止发声时行会换位，正要点的按钮可能落到别的应用上。
  const displayName = (app: AppAudio) => aliases.get(app.appId) ?? app.name;
  const runningApps = [...(snapshotApps ?? [])].sort((a, b) =>
    displayName(a).localeCompare(displayName(b), "zh-CN"),
  );
  const entries = new Map<string, Entry>();
  for (const app of runningApps) {
    entries.set(app.appId, { app, running: true, lastSeen: null });
  }
  for (const seen of settings.seenApps) {
    if (entries.has(seen.appId)) continue;
    const { lastSeen, ...info } = seen;
    entries.set(seen.appId, { app: stoppedApp(info), running: false, lastSeen });
  }
  // 置顶、隐藏、重命名过但还没有记录的，只知道标识和名称。
  for (const { appId, name } of [...settings.pinnedApps, ...settings.hiddenApps, ...settings.appAliases]) {
    if (!entries.has(appId)) {
      entries.set(appId, { app: stoppedApp({ appId, name }), running: false, lastSeen: null });
    }
  }
  const all = [...entries.values()];

  const matches: Record<Filter, (e: Entry) => boolean> = {
    all: () => true,
    running: (e) => e.running,
    pinned: (e) => pinned.has(e.app.appId),
    hidden: (e) => hidden.has(e.app.appId),
    renamed: (e) => aliases.has(e.app.appId),
  };
  const words = query.trim().toLowerCase();
  const shown = all.filter(
    (e) =>
      matches[filter](e) &&
      (!words ||
        [aliases.get(e.app.appId), e.app.name, e.app.processName].some((s) =>
          s?.toLowerCase().includes(words),
        )),
  );
  // 正在重命名的应用留在开始重命名时的位置：应用在这期间退出（换到记录中、不再符合筛选，
  // 或在记录更新前短暂不在列表中）时，这一行不会移动或消失。否则输入框被卸载，收不到失焦事件，
  // 已输入的名字就丢了。重命名结束（回车、失焦）后再回到正常位置。
  if (renaming) {
    const id = renaming.entry.app.appId;
    const current = all.find((e) => e.app.appId === id) ?? renaming.entry;
    const rest = shown.filter((e) => e.app.appId !== id);
    shown.splice(0, shown.length, ...rest);
    shown.splice(Math.min(renaming.index, shown.length), 0, current);
  }

  const clear = async () => {
    const saved = useSettingsStore.getState().settings?.seenApps ?? [];
    const result = await commands.clearAppHistory();
    setError(result.status === "error" ? result.error.message : null);
    if (result.status === "ok") {
      useUndoStore.getState().show(t.undo.appHistoryCleared, async () => {
        const restored = await commands.restoreHistory(saved, []);
        if (restored.status === "error") setError(restored.error.message);
      });
    }
  };

  return (
    <div ref={rootRef} className="mt-1.5 flex flex-col gap-2">
        <label className="flex h-8 items-center gap-2 rounded-md border border-input bg-card px-2.5 text-muted-foreground focus-within:border-primary">
          <Search size={14} aria-hidden className="shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.settings.appList.search}
            aria-label={t.settings.appList.search}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div role="group" aria-label={t.settings.appList.filters} className="flex flex-wrap gap-1.5 pt-0.5">
          {FILTERS.map(({ key, label }) => {
            const selected = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={selected}
                onClick={() => setFilter(key)}
                className={cn(
                  "relative isolate inline-flex h-6.5 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  selected
                    ? "border-transparent bg-primary text-primary-foreground"
                    : "border-border bg-card hover:bg-accent",
                )}
              >
                <Ripple />
                {label}
                <span className="tabular-nums opacity-75">{all.filter(matches[key]).length}</span>
              </button>
            );
          })}
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          {shown.length === 0 ? (
            <p className="px-3.5 py-3 text-xs text-muted-foreground">
              {all.length === 0 ? t.settings.appList.empty : t.settings.appList.noMatch}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {shown.map((entry, index) => (
                <AppEntry
                  key={entry.app.appId}
                  entry={entry}
                  alias={aliases.get(entry.app.appId) ?? null}
                  pinned={pinned.has(entry.app.appId)}
                  hidden={hidden.has(entry.app.appId)}
                  grouped={grouped.has(entry.app.appId)}
                  renaming={renaming?.entry.app.appId === entry.app.appId}
                  onPin={(on) => {
                    const app = { appId: entry.app.appId, name: entry.app.name };
                    void (on ? pinApp(app) : unpinApp(app.appId));
                  }}
                  onHide={(on) => {
                    const app = { appId: entry.app.appId, name: entry.app.name };
                    void (on ? hideApp(app) : unhideApp(app.appId));
                  }}
                  onRenameStart={() => setRenaming({ entry, index })}
                  onRenameDone={(name) => {
                    setRenaming(null);
                    if (name !== null) {
                      void renameApp({ appId: entry.app.appId, name: entry.app.name }, name || null);
                    }
                  }}
                />
              ))}
            </ul>
          )}
        </div>
        <div className="flex items-start justify-between gap-3 px-1">
          <p className="text-xs text-muted-foreground">
            {fmt(t.settings.appList.footnote, { max: MAX_SEEN_APPS })}
          </p>
          {settings.seenApps.length > 0 && (
            <button
              type="button"
              onClick={() => void clear()}
              className="relative isolate shrink-0 rounded-md px-1.5 py-0.5 text-xs text-primary hover:bg-accent"
            >
              <Ripple />
              {t.common.clearHistory}
            </button>
          )}
        </div>
        {error && <p className="px-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}

function AppEntry({
  entry,
  alias,
  pinned,
  hidden,
  grouped,
  renaming,
  onPin,
  onHide,
  onRenameStart,
  onRenameDone,
}: {
  entry: Entry;
  alias: string | null;
  pinned: boolean;
  hidden: boolean;
  grouped: boolean;
  renaming: boolean;
  onPin: (pinned: boolean) => void;
  onHide: (hidden: boolean) => void;
  onRenameStart: () => void;
  onRenameDone: (name: string | null) => void;
}) {
  const { app, running, lastSeen } = entry;
  const name = alias ?? app.name;
  const status = running
    ? app.active
      ? t.common.playing
      : t.settings.appList.running
    : lastSeen === null
      ? t.details.notRunning
      : fmt(t.settings.appList.lastSeen, { time: formatLastSeen(lastSeen) });
  // 分组中的应用在主窗口里显示在分组内，置顶不起作用。
  const pinDisabled = grouped && !pinned;

  return (
    <li
      data-details-row
      // 右键删除记录。只对没在运行、有记录的应用提供：运行中的退出后会重新记下，
      // 只置顶、隐藏或重命名过的没有记录可删。
      data-menu={menuData([
        lastSeen !== null && {
          label: t.settings.appList.removeRecord,
          action: `${REMOVE_RECORD}${app.appId}`,
        },
      ])}
      // 可以用 Tab 选中，Enter / 空格打开详情，与点击相同；↑ / ↓ 在各项之间移动（见 src/lib/keyboard-nav.ts）。
      tabIndex={0}
      data-nav="setting"
      data-nav-focus
      onClick={(e) => toggleAppDetails(e, { app, alias, running, lastSeen })}
      onKeyDown={(e) => toggleAppDetailsByKey(e, { app, alias, running, lastSeen })}
      className={cn(
        "relative isolate flex cursor-default items-center gap-3 py-1.5 pr-1.5 pl-2.5 transition-colors hover:bg-accent/60",
        // 卡片 overflow-hidden 会裁掉外侧的焦点环，画在行内侧。
        "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      <Ripple />
      <span className={cn("shrink-0 transition-opacity", !running && "opacity-50 grayscale")}>
        <AppAvatar key={app.icon ?? ""} app={app} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {renaming ? (
          <RenameInput
            label={t.main.appName}
            initial={name}
            placeholder={app.name}
            onDone={onRenameDone}
          />
        ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            <OverflowText className={cn(!running && "text-muted-foreground")}>{name}</OverflowText>
            {alias && <OverflowText className="text-xs text-muted-foreground/70">{app.name}</OverflowText>}
            {grouped && (
              <FolderClosed size={11} aria-label={t.main.group} className="shrink-0 text-muted-foreground/70" />
            )}
          </span>
        )}
        <OverflowText className={cn("text-xs", app.active ? "text-primary" : "text-muted-foreground")}>
          {status}
        </OverflowText>
      </span>
      {canRemember(app.appId) && (
        <span className="flex shrink-0 items-center">
          <IconButton
            label={fmt(
              pinDisabled
                ? t.settings.appList.pinInGroup
                : pinned
                  ? t.settings.appList.unpin
                  : t.settings.appList.pin,
              { name },
            )}
            aria-pressed={pinned}
            aria-disabled={pinDisabled}
            onClick={() => !pinDisabled && onPin(!pinned)}
            className={cn(
              "size-7",
              pinned && "text-primary",
              pinDisabled && "cursor-default opacity-40 hover:bg-transparent",
            )}
          >
            <Pin size={14} fill={pinned ? "currentColor" : "none"} />
          </IconButton>
          <IconButton
            label={fmt(hidden ? t.settings.appList.unhide : t.settings.appList.hide, { name })}
            aria-pressed={hidden}
            onClick={() => onHide(!hidden)}
            className={cn("size-7", hidden && "text-primary")}
          >
            {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          </IconButton>
          <IconButton
            label={fmt(t.settings.renameItem, { name })}
            onClick={onRenameStart}
            className="size-7"
          >
            <Pencil size={14} />
          </IconButton>
        </span>
      )}
    </li>
  );
}
