import { BookmarkPlus, FolderPlus, Pin } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AppAlias,
  type AppAudio,
  type AppGroup,
  commands,
  events,
  type OutputRole,
  type PinMode,
  type SavedApp,
  type Scene,
  type SceneApp,
} from "@/bindings";
import { Button } from "@/components/Button";
import {
  AppItem,
  canRemember,
  DragBadge,
  GroupItem,
  LISTED,
  PINNED,
  PinnedDropZone,
  type Placement,
  swapWithNeighbour,
} from "@/components/AppItems";
import { MasterSection } from "@/components/MasterSection";
import type { Renaming } from "@/components/RenameField";
import { ScenesBar } from "@/components/ScenesBar";
import { Settings as SettingsIcon } from "@/components/animate-ui/icons/settings";
import { VolumeOff } from "@/components/animate-ui/icons/volume-off";
import { IconButton } from "@/components/IconButton";
import { Ripple } from "@/components/Ripple";
import { MainPageSkeleton } from "@/components/Skeleton";
import { OverflowText } from "@/components/OverflowText";
import { PlayingIcon } from "@/components/PlayingIcon";
import { UndoToast } from "@/components/UndoToast";
import { type DropTarget, sameTarget, useAppDrag } from "@/hooks/use-app-drag";
import { useFitWindowHeight } from "@/hooks/use-fit-window-height";
import { onMenuAction } from "@/lib/context-menu";
import { closeAppDetails, closeAppDetailsOnPointerDown } from "@/lib/app-details";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/audio";
import { useSettingsStore } from "@/stores/settings";
import { t } from "@/lib/strings";

const PIN_MODES: Record<PinMode, { next: PinMode; label: string }> = {
  normal: { next: "pinned", label: t.common.pinWindow },
  pinned: { next: "pinnedOnTop", label: t.main.pinPinned },
  pinnedOnTop: { next: "normal", label: t.main.pinOnTop },
};

/**
 * 窗口固定方式：“正常（失焦隐藏）”“定住”“定住并置顶”。
 * 状态保存在后端（只在本次运行中有效），窗口重建后重新读取。
 */
function usePinMode(showPinButton: boolean) {
  const [mode, setMode] = useState<PinMode>("normal");
  /** 设置窗口打开着：这期间窗口不会自动隐藏且置顶，按钮显示为定住并置顶，关闭设置后恢复。 */
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 隐藏图钉时保存设置会把后端恢复为正常，这里的状态不会跟着变；重新显示时再读一次。
  useEffect(() => {
    if (showPinButton) commands.getPinMode().then(setMode);
  }, [showPinButton]);
  useEffect(() => {
    commands.isSettingsWindowOpen().then(setSettingsOpen);
    const unlisten = events.settingsWindow.listen((e) => setSettingsOpen(e.payload.open));
    return () => void unlisten.then((fn) => fn());
  }, []);
  const change = (next: PinMode) => {
    setMode(next);
    void commands.setPinMode(next);
  };
  /** 实际生效的方式。 */
  const shown: PinMode = settingsOpen ? "pinnedOnTop" : mode;
  return { mode, shown, settingsOpen, change };
}

/** 图钉：在三种固定方式之间循环切换。 */
function PinButton({ pin }: { pin: ReturnType<typeof usePinMode> }) {
  const { mode, shown, settingsOpen } = pin;
  const { next, label } = PIN_MODES[mode];
  return (
    <IconButton
      label={settingsOpen ? t.main.pinBySettings : label}
      aria-pressed={shown !== "normal"}
      // 不用 disabled：禁用的按钮收不到悬停，看不到说明。
      aria-disabled={settingsOpen}
      onClick={() => {
        if (settingsOpen) return;
        pin.change(next);
      }}
      className={cn(
        shown !== "normal" && "text-primary hover:text-primary",
        shown === "pinnedOnTop" && "bg-primary/15 hover:bg-primary/20",
        settingsOpen && "cursor-default",
      )}
    >
      <Pin
        size={16}
        fill={shown === "pinnedOnTop" ? "currentColor" : "none"}
        className={cn("transition-transform duration-150", shown === "normal" && "rotate-45")}
      />
    </IconButton>
  );
}

/** 列表区域的空状态或错误状态。 */
function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1 px-6 py-10 text-center text-sm text-muted-foreground">
      <div className="mb-1">{icon}</div>
      <p className="text-foreground">{title}</p>
      {hint && <p className="text-xs">{hint}</p>}
      {action}
    </div>
  );
}

/**
 * 开机自启的注册已被删掉、又没有显示快速入门时询问是否开机自启（显示快速入门时在其中选择）。
 * 选择后写入系统注册并不再询问；
 * 之后可在设置页修改。
 */
function AutostartPrompt() {
  const save = useSettingsStore((s) => s.save);
  const [error, setError] = useState<string | null>(null);
  const answer = async (enabled: boolean) => {
    // “暂不开启”也要记下，之后启动时不再自动修复或询问。
    const result = await commands.setAutostart(enabled);
    if (result.status === "error") {
      setError(result.error.message);
      return;
    }
    await save({ autostartPrompt: false });
  };
  return (
    <section
      aria-label={t.settings.autostart}
      className="mx-3 mb-2 rounded-xl border border-primary/40 bg-primary/7 px-3 py-2.5"
    >
      <p className="font-medium">{t.main.autostartQuestion}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {t.main.autostartQuestionHint}
      </p>
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <Button onClick={() => void answer(false)} className="px-3 py-1 text-xs">
          {t.main.autostartLater}
        </Button>
        <Button variant="primary" onClick={() => void answer(true)} className="px-3 py-1 text-xs">
          {t.main.autostartEnable}
        </Button>
      </div>
    </section>
  );
}

function ErrorToast() {
  const error = useAudioStore((s) => s.error);
  const clearError = useAudioStore((s) => s.clearError);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(clearError, 4000);
    return () => clearTimeout(timer);
  }, [error, clearError]);

  if (!error) return null;
  return (
    <div
      role="alert"
      className="absolute inset-x-3 bottom-3 rounded-lg border border-destructive/30 bg-card px-3 py-2 text-xs text-destructive shadow-lg"
    >
      {error}
    </div>
  );
}

const NO_APPS: SavedApp[] = [];
const NO_GROUPS: AppGroup[] = [];
const NO_ALIASES: AppAlias[] = [];
const NO_SCENES: Scene[] = [];

/**
 * 没有输出设备时 Windows 音频服务是否没在运行。没有设备满 3 秒才开始查，之后每 2 秒再查：
 * 重启音频服务时程序 1–2 秒内会自己恢复，不必提示。
 */
function useAudioServiceDown(noDevice: boolean) {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!noDevice) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const running = await commands.audioServiceRunning();
      if (cancelled) return;
      setDown(!running);
      timer = setTimeout(() => void check(), 2000);
    };
    timer = setTimeout(() => void check(), 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setDown(false);
    };
  }, [noDevice]);
  return down;
}

export function MainPage({ onOpenSettings }: { onOpenSettings: () => void }) {
  const snapshot = useAudioStore((s) => s.snapshot);
  const setMasterVolume = useAudioStore((s) => s.setMasterVolume);
  const setMasterMute = useAudioStore((s) => s.setMasterMute);
  const loadError = useAudioStore((s) => s.loadError);
  const retry = useAudioStore((s) => s.retry);

  const masterAtBottom = useSettingsStore((s) => s.settings?.masterAtBottom ?? true);
  const appsReversed = useSettingsStore((s) => s.settings?.appsReversed ?? true);
  // 标题栏按钮可在设置中隐藏；设置加载前按默认值显示。
  const showPinButton = useSettingsStore((s) => s.settings?.showPinButton ?? true);
  const showGroupButton = useSettingsStore((s) => s.settings?.showGroupButton ?? true);
  const showSceneButton = useSettingsStore((s) => s.settings?.showSceneButton ?? true);
  const showSettingsButton = useSettingsStore((s) => s.settings?.showSettingsButton ?? true);
  const showTitle = useSettingsStore((s) => s.settings?.showTitle ?? true);
  const minHeightPercent = useSettingsStore((s) => s.settings?.windowMinHeightPercent ?? 0);
  const hasHeaderButtons = showSceneButton || showGroupButton || showPinButton || showSettingsButton;
  const pin = usePinMode(showPinButton);
  const panelDrag = useSettingsStore((s) => s.settings?.panelDrag ?? "pinned");
  // 隐藏图钉时固定方式已恢复为正常（见设置页“标题栏内容”），这里不必再读后端。
  const pinShown: PinMode = pin.settingsOpen ? "pinnedOnTop" : showPinButton ? pin.mode : "normal";
  const draggable = panelDrag === "always" || (panelDrag === "pinned" && pinShown !== "normal");
  const autostartPrompt = useSettingsStore((s) => s.settings?.autostartPrompt ?? false);

  const device = snapshot?.device;
  const serviceDown = useAudioServiceDown(snapshot !== null && !device);
  const pinnedApps = useSettingsStore((s) => s.settings?.pinnedApps ?? NO_APPS);
  const hiddenApps = useSettingsStore((s) => s.settings?.hiddenApps ?? NO_APPS);
  const groups = useSettingsStore((s) => s.settings?.groups ?? NO_GROUPS);
  const pinApp = useSettingsStore((s) => s.pinApp);
  const unpinApp = useSettingsStore((s) => s.unpinApp);
  const hideApp = useSettingsStore((s) => s.hideApp);
  const addAmpApp = useSettingsStore((s) => s.addAmpApp);
  const removeAmpApp = useSettingsStore((s) => s.removeAmpApp);
  const addBackgroundApp = useSettingsStore((s) => s.addBackgroundApp);
  const removeBackgroundApp = useSettingsStore((s) => s.removeBackgroundApp);
  const createGroup = useSettingsStore((s) => s.createGroup);
  const addToGroup = useSettingsStore((s) => s.addToGroup);
  const removeFromGroup = useSettingsStore((s) => s.removeFromGroup);
  const updateGroup = useSettingsStore((s) => s.updateGroup);
  const deleteGroup = useSettingsStore((s) => s.deleteGroup);
  const reorderPinned = useSettingsStore((s) => s.reorderPinned);
  const reorderGroups = useSettingsStore((s) => s.reorderGroups);
  const reorderGroupApps = useSettingsStore((s) => s.reorderGroupApps);
  const renameApp = useSettingsStore((s) => s.renameApp);
  const appAliases = useSettingsStore((s) => s.settings?.appAliases ?? NO_ALIASES);
  // 缓存：传给 `GroupItem`，每次新建会让它无法跳过渲染。
  const aliases = useMemo(() => new Map(appAliases.map((a) => [a.appId, a.alias])), [appAliases]);
  const scenes = useSettingsStore((s) => s.settings?.scenes ?? NO_SCENES);
  const createScene = useSettingsStore((s) => s.createScene);
  const updateScene = useSettingsStore((s) => s.updateScene);
  const deleteScene = useSettingsStore((s) => s.deleteScene);
  const syncGroupMembers = useSettingsStore((s) => s.syncGroupMembers);
  const setAppVolume = useAudioStore((s) => s.setAppVolume);
  const setAppMute = useAudioStore((s) => s.setAppMute);
  const setDefaultOutput = useAudioStore((s) => s.setDefaultOutput);

  // 列表由三部分组成：置顶的应用、分组、其余应用（后端顺序：活跃在前，再按名称）。隐藏的不显示。
  const hidden = new Set(hiddenApps.map((a) => a.appId));
  const all = (snapshot?.apps ?? []).filter(
    (app) => !hidden.has(app.appId),
  );
  const grouped = new Set(groups.flatMap((g) => g.apps.map((a) => a.appId)));
  const pinned = pinnedApps.flatMap(
    (p) => all.find((a) => a.appId === p.appId && !grouped.has(a.appId)) ?? [],
  );
  const pinnedIds = new Set(pinned.map((a) => a.appId));
  const others = all.filter((a) => !pinnedIds.has(a.appId) && !grouped.has(a.appId));
  const groupApps = (group: AppGroup) =>
    group.apps.flatMap((m) => all.find((a) => a.appId === m.appId) ?? []);

  type Entry =
    { kind: "app"; app: AppAudio; placement: Placement } | { kind: "group"; group: AppGroup };
  const entries: Entry[] = [
    ...pinned.map((app): Entry => ({ kind: "app", app, placement: PINNED })),
    ...groups.map((group): Entry => ({ kind: "group", group })),
    ...others.map((app): Entry => ({ kind: "app", app, placement: LISTED })),
  ];
  // 倒序：整个列表反过来，置顶的和正在播放的都靠近底部（任务栏）。
  if (appsReversed) entries.reverse();

  const findApp = (appId: string) => all.find((a) => a.appId === appId);
  const seenApps = useSettingsStore((s) => s.settings?.seenApps);
  // 应用已退出时（如重命名途中退出）从别名或出现过的应用记录中取原名。
  const savedOf = (appId: string): SavedApp => ({
    appId,
    name:
      findApp(appId)?.name ??
      appAliases.find((a) => a.appId === appId)?.name ??
      seenApps?.find((a) => a.appId === appId)?.name ??
      appId,
  });
  const volumeOf = (appId: string) => findApp(appId)?.volume.volume ?? 1;

  /** 列表中可记住的应用（不含以 PID 标识的）的当前音量，保存为场景。 */
  const captureScene = (): SceneApp[] =>
    all
      .filter((a) => canRemember(a.appId))
      .map((a) => ({
        appId: a.appId,
        name: a.name,
        volume: a.volume.volume,
        muted: a.volume.muted,
      }));
  /** 应用场景：只调节正在运行的应用，分组成员同时更新它在组音量 100% 时的音量。 */
  const applyScene = (scene: Scene) => {
    const changed: [string, number][] = [];
    for (const saved of scene.apps) {
      const app = findApp(saved.appId);
      if (!app) continue;
      // 切换场景不渐变。
      if (Math.round(app.volume.volume * 100) !== Math.round(saved.volume * 100)) {
        setAppVolume(saved.appId, saved.volume, false);
      }
      if (app.volume.muted !== saved.muted) setAppMute(saved.appId, saved.muted, false);
      changed.push([saved.appId, saved.volume]);
    }
    void syncGroupMembers(changed);
  };

  /** 应用放到某个位置：置顶区、分组或普通区域。 */
  const moveTo = (appId: string, target: DropTarget) => {
    const inGroup = groups.some((g) => g.apps.some((m) => m.appId === appId));
    if (target.kind === "group") {
      void addToGroup(target.groupId, savedOf(appId), volumeOf(appId));
      return;
    }
    if (inGroup) void removeFromGroup(appId);
    if (target.kind === "pinned") void pinApp(savedOf(appId));
    else void unpinApp(appId);
  };
  const { drag, start: startDrag } = useAppDrag(moveTo);

  /**
   * 键盘 Alt+↑ / ↓：置顶应用、分组、组内应用与看得见的上一个 / 下一个交换位置。其他应用没有手动顺序，不处理。
   * 捕获阶段拦下，滑块不把它当成调音量。换位后列表重新排列，焦点可能丢失，放回这一行的音量滑块。
   */
  const moveByKey = (e: React.KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation();
    if (drag || e.repeat) return;
    const target = e.target as Element;
    const appRow = target.closest<HTMLElement>("[data-app-id]");
    const groupRow = target.closest<HTMLElement>("[data-group-id]");
    // 倒序时整个列表反过来，看到的“上”是顺序里的后一个；组内应用不倒序。
    const down = e.key === "ArrowDown" ? 1 : -1;
    const listStep = appsReversed ? -down : down;
    const running = (id: string) => all.some((a) => a.appId === id);
    let selector: string | null = null;
    if (appRow && groupRow?.contains(appRow)) {
      const appId = appRow.dataset.appId!;
      const group = groups.find((g) => g.id === groupRow.dataset.groupId);
      const ids = group && swapWithNeighbour(group.apps.map((m) => m.appId), appId, down, running);
      if (group && ids) void reorderGroupApps(group.id, ids);
      selector = `[data-app-id="${CSS.escape(appId)}"]`;
    } else if (appRow) {
      const appId = appRow.dataset.appId!;
      if (!pinnedIds.has(appId)) return;
      const ids = swapWithNeighbour(pinnedApps.map((a) => a.appId), appId, listStep, (id) => pinnedIds.has(id));
      if (ids) void reorderPinned(ids);
      selector = `[data-app-id="${CSS.escape(appId)}"]`;
    } else if (groupRow) {
      const groupId = groupRow.dataset.groupId!;
      const ids = swapWithNeighbour(groups.map((g) => g.id), groupId, listStep, () => true);
      if (ids) void reorderGroups(ids);
      selector = `[data-group-id="${CSS.escape(groupId)}"]`;
    }
    if (!selector) return;
    const sel = selector;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const slider = document.querySelector<HTMLElement>(`${sel} [data-volume-slider] [role=slider]`);
        if (slider && document.activeElement !== slider) slider.focus();
      }),
    );
  };

  // 列表结构：顺序、增减、会改变行高的内容（“输出到 …”一行、分组里的应用），以及拖动时出现的置顶区。
  // 传给各行作为 Motion 的 `layoutDependency`，只在它变化时测量位置、播放位置动画；只调音量时
  // 只重新渲染那一行，不再测量所有行（见下方 `AnimatePresence` 的 `presenceAffectsLayout`）。
  const rowKey = (app: AppAudio) => (app.otherOutputs.length > 0 ? `${app.appId}+` : app.appId);
  const layoutKey =
    entries
      .map((e) =>
        e.kind === "group" ? `${e.group.id}(${groupApps(e.group).map(rowKey).join()})` : rowKey(e.app),
      )
      .join("|") + (drag ? "|drag" : "");

  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const renameOutput = useSettingsStore((s) => s.renameOutput);
  const savedOutput = (id: string) => ({
    id,
    name: snapshot?.outputs.find((o) => o.id === id)?.name ?? id,
  });
  const renameDone = (name: string | null) => {
    const target = renaming;
    setRenaming(null);
    if (!target || name === null) return;
    if (target.kind === "output") {
      void renameOutput(savedOutput(target.id), name || null);
    } else if (target.kind === "group") {
      if (name) void updateGroup(target.id, { name });
    } else if (target.kind === "scene") {
      if (name) void updateScene(target.id, { name });
    } else {
      void renameApp(savedOf(target.id), name || null);
    }
  };
  // 始终是同一个函数（调用时读最新的 `renameDone`）：传给 `memo` 的分组、总音量卡片，
  // 每次新建会让它们无法跳过渲染。
  const renameDoneRef = useRef(renameDone);
  renameDoneRef.current = renameDone;
  const finishRename = useCallback((name: string | null) => renameDoneRef.current(name), []);

  const masterSection = device && (
    <MasterSection
      device={device}
      outputs={snapshot.outputs}
      atBottom={masterAtBottom}
      renaming={renaming?.kind === "output" ? renaming.id : null}
      onRenameDone={finishRename}
      onVolumeChange={setMasterVolume}
      onMuteChange={setMasterMute}
    />
  );

  // 右键菜单中的动作。回调在菜单关闭后才执行，通过 ref 读取最新状态。
  const latest = useRef({ moveTo, groups, savedOf, volumeOf, captureScene, savedOutput });
  latest.current = { moveTo, groups, savedOf, volumeOf, captureScene, savedOutput };
  useEffect(
    () =>
      onMenuAction((action) => {
        const { moveTo, groups, savedOf, volumeOf, captureScene, savedOutput } = latest.current;
        const [kind, ...rest] = action.split(":");
        const arg = rest.join(":");
        switch (kind) {
          case "pin":
            moveTo(arg, { kind: "pinned" });
            break;
          case "unpin":
          case "ungroup":
            moveTo(arg, { kind: "list" });
            break;
          case "hide":
            void hideApp(savedOf(arg));
            break;
          case "group": {
            // group:<分组标识>:<应用标识>，分组标识不含冒号。
            const [groupId, ...appId] = rest;
            moveTo(appId.join(":"), { kind: "group", groupId });
            break;
          }
          case "new-group":
            void createGroup().then((groupId) => {
              if (!groupId) return;
              void addToGroup(groupId, savedOf(arg), volumeOf(arg));
              setRenaming({ kind: "group", id: groupId });
            });
            break;
          case "toggle-group": {
            const group = groups.find((g) => g.id === arg);
            if (group) void updateGroup(arg, { expanded: !group.expanded });
            break;
          }
          case "rename-group":
            setRenaming({ kind: "group", id: arg });
            break;
          case "rename-app":
            setRenaming({ kind: "app", id: arg });
            break;
          case "reset-name":
            void renameApp(savedOf(arg), null);
            break;
          case "rename-output":
            setRenaming({ kind: "output", id: arg });
            break;
          case "open-device-list":
            void commands.openSettingsWindow("outputs");
            break;
          case "open-settings":
            void commands.openSettingsWindow(null);
            break;
          case "open-apps":
            void commands.openSettingsWindow("apps");
            break;
          // 增幅器和音量减小在同一页。
          case "open-amp":
            void commands.openSettingsWindow("amp");
            break;
          case "amp-add":
            void addAmpApp("boost", savedOf(arg));
            break;
          case "amp-remove":
            void removeAmpApp("boost", arg);
            break;
          case "reduce-add":
            void addAmpApp("reduce", savedOf(arg));
            break;
          case "reduce-remove":
            void removeAmpApp("reduce", arg);
            break;
          case "background-add":
            void addBackgroundApp(savedOf(arg));
            break;
          case "background-remove":
            void removeBackgroundApp(arg);
            break;
          case "reset-output-name":
            void renameOutput(savedOutput(arg), null);
            break;
          case "scene-overwrite":
            void updateScene(arg, { apps: captureScene() });
            break;
          case "scene-rename":
            setRenaming({ kind: "scene", id: arg });
            break;
          case "scene-delete":
            void deleteScene(arg);
            break;
          case "delete-group":
            void deleteGroup(arg);
            break;
          case "output-role": {
            // output-role:<default | communications>:<设备标识>
            const [role, ...deviceId] = rest;
            void setDefaultOutput(deviceId.join(":"), role as OutputRole);
            break;
          }
        }
      }),
    [
      hideApp,
      createGroup,
      addToGroup,
      updateGroup,
      deleteGroup,
      renameApp,
      updateScene,
      deleteScene,
      renameOutput,
      setDefaultOutput,
      addAmpApp,
      removeAmpApp,
    ],
  );

  // 点击应用行以外的位置时收起详情浮窗；切换到设置页时也收起。
  useEffect(() => {
    document.addEventListener("pointerdown", closeAppDetailsOnPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", closeAppDetailsOnPointerDown, true);
      closeAppDetails();
    };
  }, []);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useFitWindowHeight(rootRef, scrollRef, contentRef);

  // 列表滚到顶或底后还往外滚：列表在滚动区里弹。
  const onListWheel = useOverscrollBounce(contentRef);

  // 倒序时列表可滚动，默认停在底部，先看到正在播放的应用。
  const loaded = snapshot !== null;
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (appsReversed && loaded && scroll) scroll.scrollTop = scroll.scrollHeight;
  }, [appsReversed, loaded]);

  return (
    // 外层占满窗口，面板贴着底边或顶边，高度由 useFitWindowHeight 设置；窗口里面板以外的部分透明、
    // 点击穿透（见 src-tauri/src/window.rs 的 fit_height）。面板自己画底色、圆角和边框。
    <div className="flex h-full flex-col justify-end">
      <div
        ref={rootRef}
        data-panel
        // 最小高度：屏幕高度的百分比（来自设置），不低于 160 px，窗口比它矮时以窗口为限。
        // 与后端 `window::fitted_height` 一致；`screen.height` 为窗口所在屏幕的高度（逻辑像素）。
        style={{
          minHeight: `min(max(160px, ${(window.screen.height * minHeightPercent) / 100}px), 100%)`,
        }}
        className="relative flex h-full max-h-full flex-col overflow-hidden rounded-panel border border-border bg-background"
      >
        {/* 标题和按钮都隐藏时不显示标题栏，只留出上边距。 */}
        {showTitle || hasHeaderButtons ? (
          // 按住标题栏空白处或标题拖动窗口（子元素要各自标上才算）。位置不记住，下次打开仍贴近托盘。
          <header
            data-tauri-drag-region={draggable || undefined}
            className={cn(
              "flex items-center px-4 pt-3 pb-2",
              showTitle ? "justify-between" : "justify-end",
            )}
          >
            {showTitle && (
              <h1
                data-tauri-drag-region={draggable || undefined}
                className="min-w-0 text-sm font-semibold"
              >
                <OverflowText data-tauri-drag-region={draggable || undefined}>
                  {t.common.appName}
                </OverflowText>
              </h1>
            )}
            <div className="flex items-center gap-0.5">
              {showSceneButton && (
                <IconButton
                  label={t.main.saveSceneButton}
                  disabled={!all.some((a) => canRemember(a.appId))}
                  onClick={() =>
                    void createScene(captureScene()).then((id) => {
                      if (id) setRenaming({ kind: "scene", id });
                    })
                  }
                >
                  <BookmarkPlus size={16} />
                </IconButton>
              )}
              {showGroupButton && (
                <IconButton
                  label={t.common.newGroup}
                  onClick={() =>
                    void createGroup().then((id) => {
                      if (id) setRenaming({ kind: "group", id });
                    })
                  }
                >
                  <FolderPlus size={16} />
                </IconButton>
              )}
              {showPinButton && <PinButton pin={pin} />}
              {showSettingsButton && (
                <IconButton label={t.common.settings} onClick={onOpenSettings}>
                  <SettingsIcon size={16} />
                </IconButton>
              )}
            </div>
          </header>
        ) : (
          <div aria-hidden className="h-3 shrink-0" />
        )}

        {autostartPrompt && <AutostartPrompt />}
        {scenes.length > 0 && device && (
          <ScenesBar
            scenes={scenes}
            apps={all}
            aliases={aliases}
            renaming={renaming}
            onRenameDone={finishRename}
            onApply={applyScene}
          />
        )}

        {/* 系统音量固定在顶部（或底部），只有应用列表滚动。 */}
        {device && !masterAtBottom && masterSection}

        {/* layoutScroll：列表滚动后，排序动画仍能算对位置。 */}
        <motion.div
          ref={scrollRef}
          layoutScroll
          // 列表滚动后应用行移了位置，收起详情浮窗。
          onScroll={closeAppDetails}
          onWheel={onListWheel}
          // 有总音量时，滚动区伸到总音量卡片后面一个圆角半径，列表滚动时能从卡片的两个圆角外露出来；
          // 内容在这一侧多留出同样的距离，滚到头时不被卡片挡住，不滚动时外观不变。滚动条不伸过去。
          // isolate：列表里的浮层（如重命名输入框）不会盖住总音量的设备列表。
          className={cn(
            "scroll-area scroll-area-autohide isolate min-h-0 flex-1 overflow-y-auto",
            device &&
              (masterAtBottom
                ? "-mb-(--radius-xl) [&::-webkit-scrollbar-track]:mb-(--radius-xl)"
                : "-mt-(--radius-xl) [&::-webkit-scrollbar-track]:mt-(--radius-xl)"),
          )}
        >
          <div
            ref={contentRef}
            className={cn(
              !device
                ? "pb-3"
                : masterAtBottom
                  ? "pb-[calc(var(--radius-xl)+8px)]"
                  : "pt-[calc(var(--radius-xl)+8px)] pb-3",
              STRETCH_Y_CLASS,
            )}
          >
            {snapshot === null && loadError ? (
              <EmptyState
                icon={<VolumeOff size={24} />}
                title={t.main.loadFailed}
                hint={loadError}
                action={
                  <button
                    type="button"
                    onClick={() => void retry()}
                    className="relative isolate mt-1 rounded-md border border-border bg-card px-3 py-1 text-foreground hover:bg-accent"
                  >
                    <Ripple />
                    {t.common.retry}
                  </button>
                }
              />
            ) : snapshot === null ? (
              <MainPageSkeleton masterAtBottom={masterAtBottom} />
            ) : !device ? (
              <EmptyState
                icon={<VolumeOff size={24} />}
                title={serviceDown ? t.main.serviceDown : t.common.noOutputDevice}
                hint={serviceDown ? t.main.serviceDownHint : t.main.noDeviceHint}
              />
            ) : entries.length === 0 ? (
              <EmptyState
                icon={<PlayingIcon size={24} />}
                title={t.main.noApps}
                action={
                  <div className="mt-1 flex gap-3">
                    {(
                      [
                        ["outputs", t.main.openOutputs],
                        ["apps", t.main.openApps],
                      ] as const
                    ).map(([page, label]) => (
                      <button
                        key={page}
                        type="button"
                        onClick={() => void commands.openSettingsWindow(page)}
                        className="rounded-sm text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                }
              />
            ) : (
              // 可滚动时滚轮用于滚动列表，不调节应用音量；系统音量不受影响。
              // 拖动应用时，整个列表是“普通区域”（取消置顶、移出分组）。
              <ul
                // 切换输出设备时以设备为 key 重建，新设备的应用整体淡入（见下方注释）。
                key={device?.id}
                data-drop="list"
                onKeyDownCapture={moveByKey}
                className="relative flex flex-col gap-row-gap pr-1 pl-3 motion-safe:animate-page-in"
              >
                {/* 拖动时在列表开头（倒序时在末尾）显示置顶区。 */}
                {drag && !appsReversed && <PinnedDropZone drag={drag} />}
                {/*
                  首次显示不播放进入动画。切换输出设备时整份列表换成新设备的应用：以设备为 key
                  重建列表，整体淡入一次，不让旧设备的每一行各自淡出、其余行滑动（几行叠在一起，看着抖）。
                */}
                {/*
                  presenceAffectsLayout 关闭：默认每次渲染列表都让所有行重新渲染（以便测量位置），调一个应用的
                  音量也一样，应用多时很卡。改由 `layoutKey` 在列表结构变化时让各行重新渲染、测量。
                */}
                <AnimatePresence
                  key={device?.id}
                  initial={false}
                  mode="popLayout"
                  presenceAffectsLayout={false}
                >
                  {entries.map((entry) =>
                    entry.kind === "group" ? (
                      <GroupItem
                        key={entry.group.id}
                        group={entry.group}
                        apps={groupApps(entry.group)}
                        groups={groups}
                        aliases={aliases}
                        renaming={renaming}
                        onRenameDone={finishRename}
                        scrollAreaRef={scrollRef}
                        dragAppId={drag?.appId ?? null}
                        dropActive={
                          !!drag &&
                          sameTarget(drag.target, { kind: "group", groupId: entry.group.id })
                        }
                        hiddenCount={entry.group.apps.filter((m) => hidden.has(m.appId)).length}
                        onDragStart={startDrag}
                        layoutKey={layoutKey}
                      />
                    ) : (
                      <AppItem
                        key={entry.app.appId}
                        app={entry.app}
                        alias={aliases.get(entry.app.appId)}
                        onRenameDone={
                          renaming?.kind === "app" && renaming.id === entry.app.appId
                            ? finishRename
                            : undefined
                        }
                        placement={entry.placement}
                        groups={groups}
                        scrollAreaRef={scrollRef}
                        dragging={drag?.appId === entry.app.appId}
                        detailsDisabled={!!drag || renaming !== null}
                        onDragStart={startDrag}
                        layoutKey={layoutKey}
                      />
                    ),
                  )}
                </AnimatePresence>
                {drag && appsReversed && <PinnedDropZone drag={drag} />}
              </ul>
            )}
          </div>
        </motion.div>

        {device && masterAtBottom && <div className="pb-3">{masterSection}</div>}

        <ErrorToast />
        <UndoToast />
      </div>
      {/* 放在面板外：面板带 translate（列表回弹），里面的 fixed 元素会按面板定位并被裁掉。 */}
      {drag && <DragBadge drag={drag} />}
    </div>
  );
}
