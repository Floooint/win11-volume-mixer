import { Feather, Plus, Search, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type AmpMode, type AppAudio, commands, type LimiterMode, type SavedApp } from "@/bindings";
import { AppAvatar } from "@/components/AppAvatar";
import { BoostBar } from "@/components/BoostBar";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { RichText } from "@/components/RichText";
import { Ripple } from "@/components/Ripple";
import {
  NumberInput,
  Select,
  type SelectOption,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { formatLastSeen } from "@/lib/time";
import { cn } from "@/lib/utils";
import { plain } from "@/lib/rich-text";
import { fmt, t } from "@/lib/strings";
import { useAudioStore } from "@/stores/audio";
import { type AmpKind, ampBoostMax, useSettingsStore } from "@/stores/settings";

const MODES: SelectOption<AmpMode>[] = [
  { value: "apps", label: t.amp.modes.apps },
  { value: "overall", label: t.amp.modes.overall },
];

const REDUCE_MODES: SelectOption<AmpMode>[] = [
  { value: "apps", label: t.amp.reduceModes.apps },
  { value: "overall", label: t.amp.reduceModes.overall },
];

const LIMITERS: SelectOption<LimiterMode>[] = [
  { value: "lookahead", label: t.amp.limiters.lookahead },
  { value: "soft", label: t.amp.limiters.soft },
  { value: "none", label: t.amp.limiters.none },
];

/** 与后端 `config::AMP_DUCK_RANGE` 一致。 */
const DUCK_RANGE = [1, 30] as const;

/**
 * 本程序不放大也不减小，以 PID 标识的应用重启后标识会变，都不能加入；增幅器也不放大系统声音
 * （音量减小可以）。
 */
const canAdd = (kind: AmpKind, appId: string, own: string | null) =>
  (kind === "reduce" || appId !== "system") && appId !== own && !appId.startsWith("pid:");

/** 可以加入的应用：正在运行的，或用过声音的（`seenApps`）。 */
export type Candidate = {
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
export const avatarOf = (appId: string, name: string, icon: string | null): AppAudio => ({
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
 * 设置页“增幅器（Beta）”：增幅器的总开关（打开前确认风险），模式、限幅等；音量减小的开关、模式；
 * 以及两者单应用模式下加入的应用（从正在运行和用过声音的应用中挑，每个一条增幅条 / 减小条）。
 * 规则见 src-tauri/src/audio/boost.rs。`only`：只显示其中一个功能（快速入门里两者各占一步）。
 */
export function AmpSettings({ only }: { only?: AmpKind }) {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  const addAmpApp = useSettingsStore((s) => s.addAmpApp);
  const removeAmpApp = useSettingsStore((s) => s.removeAmpApp);
  const previewAmpLevel = useSettingsStore((s) => s.previewAmpLevel);
  const commitAmpLevel = useSettingsStore((s) => s.commitAmpLevel);
  const [confirming, setConfirming] = useState<"enable" | "extended" | null>(null);
  const known = useAppCandidates();
  if (!settings || !known) return null;
  const s = settings;
  const { own, candidates, runningIds, icons, nameOf } = known;

  type Key = keyof typeof s;
  const isDefault = (key: Key) => !defaults || s[key] === defaults[key];
  const reset = (key: Key) => defaults && void save({ [key]: defaults[key] });
  const max = ampBoostMax(s);
  const boostIds = new Set(s.ampApps.map((a) => a.appId));
  const reduceIds = new Set(s.reduceApps.map((a) => a.appId));

  // 两边不能都是整体：一边选整体时，另一边若是整体改为单应用（2026-12-09 用户决定）。
  const setMode = (kind: AmpKind, mode: AmpMode) => {
    const otherOverall = kind === "boost" ? s.reduceMode === "overall" : s.ampMode === "overall";
    const other = mode === "overall" && otherOverall;
    void save(
      kind === "boost"
        ? { ampMode: mode, ...(other && { reduceMode: "apps" as const }) }
        : { reduceMode: mode, ...(other && { ampMode: "apps" as const }) },
    );
  };

  /**
   * 单应用模式下加入的应用：每个一条增幅条 / 减小条，下面是“+ 加入应用”。放在开关的子设置里，
   * 和开关同一张卡片，看得出属于哪个功能。
   */
  const appsRow = (kind: AmpKind) => {
    const boost = kind === "boost";
    const items = boost
      ? s.ampApps.map((a) => ({ appId: a.appId, name: a.name, value: a.boost }))
      : s.reduceApps.map((a) => ({ appId: a.appId, name: a.name, value: a.percent }));
    const mine = boost ? boostIds : reduceIds;
    const other = boost ? reduceIds : boostIds;
    // 已在另一边的也能加入（加入后从那边移出），右侧注明。
    const addable = [...candidates.values()]
      .filter((c) => canAdd(kind, c.appId, own) && !mine.has(c.appId))
      .map((c) =>
        other.has(c.appId) ? { ...c, note: boost ? t.amp.inReduce : t.amp.inBoost } : c,
      );
    return (
      <SettingRow
        title={boost ? t.amp.apps : t.amp.reduceApps}
        below={
          <div className="flex flex-col gap-2">
            {items.length > 0 && (
              <ul className="flex flex-col gap-2">
                {items.map((app) => {
                  const name = nameOf(app.appId) ?? app.name;
                  return (
                    <li key={app.appId} className="flex items-center gap-2.5">
                      <AppAvatar
                        key={icons.get(app.appId) ?? ""}
                        app={avatarOf(app.appId, name, icons.get(app.appId) ?? null)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <OverflowText className="text-sm">{name}</OverflowText>
                          <span className="flex shrink-0 items-center gap-1">
                            {!runningIds.has(app.appId) && (
                              <span className="text-xs text-muted-foreground">
                                {t.amp.notRunning}
                              </span>
                            )}
                            <IconButton
                              label={`${boost ? t.amp.remove : t.amp.reduceRemove}：${name}`}
                              onClick={() => void removeAmpApp(kind, app.appId)}
                              className="size-6"
                            >
                              <X size={13} />
                            </IconButton>
                          </span>
                        </div>
                        <BoostBar
                          kind={kind}
                          label={fmt(boost ? t.amp.boostLabel : t.amp.reduceLabel, { name })}
                          value={app.value}
                          max={boost ? max : undefined}
                          onChange={(v) => previewAmpLevel(kind, app.appId, v)}
                          onCommit={(v) => void commitAmpLevel(kind, app.appId, v)}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <AddAppPicker
              candidates={addable}
              onAdd={(app) => void addAmpApp(kind, app)}
              hint={boost ? t.amp.addHint : t.amp.reduceAddHint}
            />
          </div>
        }
      />
    );
  };

  return (
    <>
      {only !== "reduce" && (
        <SettingsGroup>
          <SettingRow
            icon={Zap}
            title={t.amp.enable}
            description={t.amp.enableDescription}
            isDefault={isDefault("ampEnabled")}
            onReset={() => reset("ampEnabled")}
            // 关闭时收起子设置，同“输出设备快捷切换”。
            subOpen={s.ampEnabled}
            sub={
              <SubSettings>
                <SettingRow
                  title={t.amp.mode}
                  help={t.amp.modeHelp}
                  isDefault={isDefault("ampMode")}
                  onReset={() => reset("ampMode")}
                >
                  <Select
                    label={t.amp.mode}
                    value={s.ampMode}
                    options={MODES}
                    onChange={(mode) => setMode("boost", mode)}
                  />
                </SettingRow>
                {s.ampMode === "apps" && appsRow("boost")}
                {s.ampMode === "overall" && (
                  <SettingRow
                    title={t.amp.overallBoost}
                    below={
                      <BoostBar
                        label={t.amp.overallBoost}
                        value={s.ampOverallBoost}
                        max={max}
                        onChange={(v) => previewAmpLevel("boost", null, v)}
                        onCommit={(v) => void commitAmpLevel("boost", null, v)}
                      />
                    }
                  />
                )}
                <SettingRow
                  title={t.amp.allowExtended}
                  help={t.amp.allowExtendedHelp}
                  isDefault={isDefault("ampAllowExtended")}
                  onReset={() => reset("ampAllowExtended")}
                >
                  <Switch
                    label={t.amp.allowExtended}
                    checked={s.ampAllowExtended}
                    onChange={(on) =>
                      on ? setConfirming("extended") : void save({ ampAllowExtended: false })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title={t.amp.limiter}
                  help={t.amp.limiterHelp}
                  isDefault={isDefault("ampLimiter")}
                  onReset={() => reset("ampLimiter")}
                >
                  <Select
                    label={t.amp.limiter}
                    value={s.ampLimiter}
                    options={LIMITERS}
                    onChange={(ampLimiter) => void save({ ampLimiter })}
                  />
                </SettingRow>
                <SettingRow
                  title={t.amp.duck}
                  help={t.amp.duckHelp}
                  isDefault={isDefault("ampDuckPercent")}
                  onReset={() => reset("ampDuckPercent")}
                >
                  <span className="flex items-center gap-1.5">
                    <NumberInput
                      label={t.amp.duck}
                      value={s.ampDuckPercent}
                      min={DUCK_RANGE[0]}
                      max={DUCK_RANGE[1]}
                      step={1}
                      onCommit={(v) => v !== null && void save({ ampDuckPercent: v })}
                    />
                    %
                  </span>
                </SettingRow>
              </SubSettings>
            }
          >
            <Switch
              label={plain(t.amp.enable)}
              checked={s.ampEnabled}
              onChange={(on) => (on ? setConfirming("enable") : void save({ ampEnabled: false }))}
            />
          </SettingRow>
        </SettingsGroup>
      )}
      {only !== "boost" && (
        <SettingsGroup>
          <SettingRow
            icon={Feather}
            title={t.amp.reduceEnable}
            description={t.amp.reduceEnableDescription}
            isDefault={isDefault("reduceEnabled")}
            onReset={() => reset("reduceEnabled")}
            subOpen={s.reduceEnabled}
            sub={
              <SubSettings>
                <SettingRow
                  title={t.amp.mode}
                  help={t.amp.reduceModeHelp}
                  isDefault={isDefault("reduceMode")}
                  onReset={() => reset("reduceMode")}
                >
                  <Select
                    label={t.amp.mode}
                    value={s.reduceMode}
                    options={REDUCE_MODES}
                    onChange={(mode) => setMode("reduce", mode)}
                  />
                </SettingRow>
                {s.reduceMode === "apps" && appsRow("reduce")}
                {s.reduceMode === "overall" && (
                  <SettingRow
                    title={t.amp.overallReduce}
                    below={
                      <BoostBar
                        kind="reduce"
                        label={t.amp.overallReduce}
                        value={s.reduceOverallPercent}
                        onChange={(v) => previewAmpLevel("reduce", null, v)}
                        onCommit={(v) => void commitAmpLevel("reduce", null, v)}
                      />
                    }
                  />
                )}
              </SubSettings>
            }
          >
            <Switch
              label={t.amp.reduceEnable}
              checked={s.reduceEnabled}
              onChange={(reduceEnabled) => void save({ reduceEnabled })}
            />
          </SettingRow>
        </SettingsGroup>
      )}
      {confirming === "enable" && (
        <ConfirmDialog
          title={t.amp.enableTitle}
          confirmLabel={t.amp.enableConfirm}
          cancelLabel={t.common.cancel}
          onConfirm={() => {
            setConfirming(null);
            void save({ ampEnabled: true });
          }}
          onCancel={() => setConfirming(null)}
        >
          <p className="whitespace-pre-line">
            <RichText text={t.amp.enableBody} />
          </p>
        </ConfirmDialog>
      )}
      {confirming === "extended" && (
        <ConfirmDialog
          title={t.amp.allowExtendedTitle}
          confirmLabel={t.amp.allowExtendedConfirm}
          cancelLabel={t.common.cancel}
          onConfirm={() => {
            setConfirming(null);
            void save({ ampAllowExtended: true });
          }}
          onCancel={() => setConfirming(null)}
        >
          <p>
            <RichText text={t.amp.allowExtendedBody} />
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
