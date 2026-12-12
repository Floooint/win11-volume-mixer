import { Plus, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AppAudio, commands, type SavedApp } from "@/bindings";
import { AppAvatar } from "@/components/AppAvatar";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { Ripple } from "@/components/Ripple";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { formatLastSeen } from "@/lib/time";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { useAudioStore } from "@/stores/audio";
import { useSettingsStore } from "@/stores/settings";

/** 可以加入的应用：正在运行的，或用过声音的（`seenApps`）。 */
type Candidate = {
  appId: string;
  name: string;
  icon: string | null;
  processName: string | null;
  /** 正在运行时为 `null`。 */
  lastSeen: number | null;
  /** 已在另一边时的提示（加入后从那边移出），代替右侧的运行状态。 */
  note?: string;
};

/**
 * “+ 加入应用”：点开后在卡片里展开搜索框和应用列表（正在运行的在前，再是应用记录），点一项即加入并收起。
 * 搜索框里按 Esc 收起。
 */
export function AddAppPicker({
  candidates,
  onAdd,
  hint,
}: {
  candidates: Candidate[];
  onAdd: (app: SavedApp) => void;
  /** 显示在按钮右侧，说明还能从哪里加入。 */
  hint: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  /** 列表滚到头后还往外滚时回弹，同主窗口和设置页（见 src/lib/elastic.ts）。 */
  const onListWheel = useOverscrollBounce(listRef);
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const words = query.trim().toLowerCase();
  const shown = candidates.filter(
    (c) => !words || [c.name, c.processName].some((s) => s?.toLowerCase().includes(words)),
  );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          className={cn(
            "relative isolate inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-primary hover:bg-accent",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          )}
        >
          <Ripple />
          <Plus size={13} aria-hidden className={cn("transition-transform", open && "rotate-45")} />
          {t.amp.add}
        </button>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <Expand open={open} fitWindow={false}>
        <div className="flex flex-col gap-1.5 pt-1.5 pb-0.5">
          <label className="flex h-8 items-center gap-2 rounded-md border border-input bg-background px-2.5 text-muted-foreground focus-within:border-primary">
            <Search size={14} aria-hidden className="shrink-0" />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                // 只收起列表，不关闭设置窗口。
                e.preventDefault();
                close();
              }}
              placeholder={t.settings.appList.search}
              aria-label={t.settings.appList.search}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          {shown.length === 0 ? (
            <p className="px-1 py-1 text-xs text-muted-foreground">
              {candidates.length === 0 ? t.amp.noCandidates : t.settings.appList.noMatch}
            </p>
          ) : (
            // overscroll-contain：滚到头时只回弹，不接着滚设置页。
            <div
              onWheel={onListWheel}
              className="scroll-area max-h-56 overflow-y-auto overscroll-contain"
            >
              <ul
                ref={listRef}
                // 先设为 0：变量会继承，没回弹过时会读到设置页的值，设置页回弹时列表多移一倍。
                className={cn("flex flex-col [--list-stretch:0px]", STRETCH_Y_CLASS)}
              >
                {shown.map((c) => (
                  <li key={c.appId}>
                    <button
                      type="button"
                      onClick={() => {
                        onAdd({ appId: c.appId, name: c.name });
                        close();
                      }}
                      className={cn(
                        "relative isolate flex w-full items-center gap-2.5 rounded-md px-1.5 py-1 text-left hover:bg-accent",
                        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                      )}
                    >
                      <Ripple />
                      <AppAvatar key={c.icon ?? ""} app={avatarOf(c.appId, c.name, c.icon)} />
                      <OverflowText className="min-w-0 flex-1 text-sm">{c.name}</OverflowText>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {c.note ??
                          (c.lastSeen === null
                            ? t.settings.appList.running
                            : fmt(t.settings.appList.lastSeen, { time: formatLastSeen(c.lastSeen) }))}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Expand>
    </div>
  );
}

/** 没在运行的应用只有记下的信息，拼成 `AppAvatar` 要的样子。 */
const avatarOf = (appId: string, name: string, icon: string | null): AppAudio => ({
  appId,
  name,
  icon,
  processName: null,
  exePath: null,
  volume: { volume: 1, muted: false },
  active: false,
  sessions: [],
  otherOutputs: [],
  boostFailed: false,
  background: false,
});

/**
 * 增幅器、音量减小、后台静音的应用名单共用：可以加入的应用（正在运行的在前、按名称排，再是应用记录，
 * 按上次出现的时间），以及名单里显示用的名称（含重命名）、图标、是否在运行。设置还没读到时为 `null`。
 */
export function useAppCandidates() {
  const s = useSettingsStore((s) => s.settings);
  const running = useAudioStore((s) => s.snapshot?.apps);
  const [own, setOwn] = useState<string | null>(null);
  useEffect(() => {
    void commands.getOwnAppId().then(setOwn);
  }, []);
  if (!s) return null;
  const aliases = new Map(s.appAliases.map((a) => [a.appId, a.alias]));
  const runningIds = new Set(running?.map((a) => a.appId));
  const icons = new Map<string, string | null>([
    ...s.seenApps.map((a) => [a.appId, a.icon] as const),
    ...(running ?? []).map((a) => [a.appId, a.icon] as const),
  ]);
  // 正在运行的按名称排，记录按上次出现的时间（新的在前，后端已排好）。
  const candidates = new Map<string, Candidate>();
  const runningSorted = [...(running ?? [])].sort((a, b) =>
    (aliases.get(a.appId) ?? a.name).localeCompare(aliases.get(b.appId) ?? b.name, "zh-CN"),
  );
  for (const app of runningSorted) {
    candidates.set(app.appId, { ...app, name: aliases.get(app.appId) ?? app.name, lastSeen: null });
  }
  for (const app of s.seenApps) {
    if (!candidates.has(app.appId)) {
      candidates.set(app.appId, { ...app, name: aliases.get(app.appId) ?? app.name });
    }
  }
  return { own, candidates, runningIds, icons, nameOf: (appId: string) => aliases.get(appId) };
}

/**
 * 应用名单里的一行：头像、名称、没在运行时注明“未运行”、移出按钮。
 * 有 `below`（增幅条 / 减小条）时“未运行”和移出按钮放在名称同一行右侧，下面是 `below`；
 * 否则“未运行”在名称下面，右侧依次是 `control` 和移出按钮。
 */
export function AppListRow({
  appId,
  name,
  icon,
  running,
  removeLabel,
  onRemove,
  control,
  below,
}: {
  appId: string;
  name: string;
  icon: string | null;
  running: boolean;
  removeLabel: string;
  onRemove: () => void;
  control?: ReactNode;
  below?: ReactNode;
}) {
  const notRunning = !running && (
    <span className="text-xs text-muted-foreground">{t.details.notRunning}</span>
  );
  const remove = (
    <IconButton label={removeLabel} onClick={onRemove} className="size-6">
      <X size={13} />
    </IconButton>
  );
  return (
    <li className="flex items-center gap-2.5">
      <AppAvatar key={icon ?? ""} app={avatarOf(appId, name, icon)} />
      {below ? (
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <OverflowText className="text-sm">{name}</OverflowText>
            <span className="flex shrink-0 items-center gap-1">
              {notRunning}
              {remove}
            </span>
          </div>
          {below}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 flex-col">
            <OverflowText className="text-sm">{name}</OverflowText>
            {notRunning}
          </div>
          {control}
          {remove}
        </>
      )}
    </li>
  );
}
