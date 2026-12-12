import {
  ChevronRight,
  GripVertical,
  LayoutGrid,
  Moon,
  MoonStar,
  Pin,
  TriangleAlert,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type Ref,
  type RefObject,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AppAudio, type AppGroup, commands, type OutputAlias } from "@/bindings";
import { AppAvatar } from "@/components/AppAvatar";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { OverflowText } from "@/components/OverflowText";
import { BoostBar } from "@/components/BoostBar";
import { VolumeRow } from "@/components/VolumeRow";
import { type DragState, sameTarget } from "@/hooks/use-app-drag";
import { announceHeightAnimation } from "@/hooks/use-fit-window-height";
import { type MenuItem, menuData } from "@/lib/context-menu";
import { closeAppDetails, soundCount, toggleAppDetails } from "@/lib/app-details";
import { enterCard, isEntered, leaveCard } from "@/lib/keyboard-nav";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/audio";
import { AMP_BOOST_MIN, ampBoostMax, useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";
import { RenameField, type Renaming } from "@/components/RenameField";

const NO_OUTPUT_ALIASES: OutputAlias[] = [];

/** 列表动画的时长与曲线，与窗口高度动画（animation.rs 的 RESIZE）一致。 */
const LIST_TRANSITION = { duration: 0.18, ease: [0.33, 1, 0.68, 1] } as const;

/** 能否置顶 / 隐藏 / 分组：以 PID 标识的应用重启后标识会变，不写入设置。 */
export function canRemember(appId: string) {
  return !appId.startsWith("pid:");
}

/**
 * 应用在默认设备以外播放时，所在设备的名称（用户起的名称优先），用“、”连接；都在默认设备上时为空。
 * 返回字符串，行组件只在名称变化时重新渲染。
 */
function useOtherOutputNames(ids: string[]) {
  const outputs = useAudioStore((s) => s.snapshot?.outputs);
  const outputAliases = useSettingsStore((s) => s.settings?.outputAliases ?? NO_OUTPUT_ALIASES);
  return ids
    .map(
      (id) =>
        outputAliases.find((a) => a.id === id)?.alias ??
        outputs?.find((o) => o.id === id)?.name ??
        t.names.unknownDevice,
    )
    .join("、");
}

/** 列表中一个应用所在的位置，决定右键菜单和拖动手柄。 */
export type Placement = { kind: "pinned" } | { kind: "group"; group: AppGroup } | { kind: "list" };
export const PINNED: Placement = { kind: "pinned" };
export const LISTED: Placement = { kind: "list" };

/**
 * 一个应用。出现时淡入，退出时原地淡出（`popLayout` 下立即让出位置，列表高度只变化一次，
 * 由窗口高度动画过渡），位置变化时平滑移动。`ref` 由 `AnimatePresence` 使用。
 * 悬停时左侧出现拖动手柄，可拖到置顶区、分组或普通区域（只从手柄开始拖动，不影响音量滑块）。
 *
 * 用 `memo`：调一个应用的音量时整个列表都会重新渲染，其他应用的数据没变就跳过（应用多时拖动
 * 滑块明显卡顿）。传进来的对象和函数都要保持不变：位置用 `PINNED` / `LISTED` 或分组里缓存的值。
 */
export const AppItem = memo(function AppItem({
  app,
  alias,
  onRenameDone,
  placement,
  groups,
  scrollAreaRef,
  dragging,
  detailsDisabled,
  onDragStart,
  layoutKey,
  ref,
}: {
  app: AppAudio;
  /** 用户起的名称，优先于应用名显示。 */
  alias: string | undefined;
  /**
   * 只在正在重命名这个应用时传入，名称处显示输入框。重命名结束：`name` 为新名称
   * （空字符串恢复原名），取消时为 `null`。
   */
  onRenameDone?: (name: string | null) => void;
  placement: Placement;
  groups: AppGroup[];
  scrollAreaRef: RefObject<HTMLElement | null>;
  dragging: boolean;
  /** 拖动或重命名期间点击不显示详情。 */
  detailsDisabled: boolean;
  /** `useAppDrag` 的 `start`。 */
  onDragStart: (
    appId: string,
    name: string,
    from: Placement["kind"],
    e: React.PointerEvent,
  ) => void;
  /**
   * 列表结构（见 MainPage 的 `layoutKey`），变化时才测量位置、播放位置动画。
   * 组内应用不传，跟着分组重新渲染时都测量。
   */
  layoutKey?: string;
  ref?: Ref<HTMLLIElement>;
}) {
  const setAppVolume = useAudioStore((s) => s.setAppVolume);
  const setAppMute = useAudioStore((s) => s.setAppMute);
  const setMemberVolume = useSettingsStore((s) => s.setMemberVolume);
  // 增幅器单应用模式下的增幅（百分比），没加入增幅器时为 `undefined`。
  // 系统声音不放大（见 src-tauri/src/audio/boost.rs），不出现加入增幅器的菜单。
  const ampApps = useSettingsStore((s) =>
    s.settings?.ampEnabled && s.settings.ampMode === "apps" && app.appId !== "system"
      ? s.settings.ampApps
      : null,
  );
  const boost = ampApps?.find((a) => a.appId === app.appId)?.boost;
  // 音量减小单应用模式下的比例（百分比），同上；系统声音也能减小。
  const reduceApps = useSettingsStore((s) =>
    s.settings?.reduceEnabled && s.settings.reduceMode === "apps" ? s.settings.reduceApps : null,
  );
  const reduce = reduceApps?.find((a) => a.appId === app.appId)?.percent;
  // 开启时右键可打开对应设置（单应用、整体模式都显示）。
  const ampOn = useSettingsStore((s) => !!s.settings?.ampEnabled) && app.appId !== "system";
  const reduceOn = useSettingsStore((s) => !!s.settings?.reduceEnabled);
  // 后台静音开着时右键可加入 / 移出；系统声音没有窗口，一直算后台，不能加入。
  const backgroundApps = useSettingsStore((s) =>
    s.settings?.backgroundMute && app.appId !== "system" ? s.settings.backgroundApps : null,
  );
  const background = backgroundApps?.find((a) => a.appId === app.appId);
  const backgroundLower = useSettingsStore((s) => s.settings?.backgroundLowerPercent ?? 30);
  const backgroundTip =
    background?.action === "lower"
      ? fmt(t.background.lowered, { percent: backgroundLower })
      : t.background.muted;
  const boostMax = useSettingsStore((s) => (s.settings ? ampBoostMax(s.settings) : AMP_BOOST_MIN));
  const previewAmpLevel = useSettingsStore((s) => s.previewAmpLevel);
  const commitAmpLevel = useSettingsStore((s) => s.commitAmpLevel);
  const remember = canRemember(app.appId);
  const inGroup = placement.kind === "group";
  const name = alias ?? app.name;
  const otherOutputs = useOtherOutputNames(app.otherOutputs);
  const startDrag = (e: React.PointerEvent) => onDragStart(app.appId, name, placement.kind, e);
  const showNames = useSettingsStore((s) => s.settings?.showAppNames ?? true);
  const showInfo = useSettingsStore((s) => s.settings?.showAppInfo ?? true);
  const sounds = soundCount(app);
  const info =
    [
      otherOutputs && fmt(t.common.outputTo, { name: otherOutputs }),
      sounds > 1 && fmt(t.common.soundCount, { count: sounds }),
    ]
      .filter(Boolean)
      .join(" · ") || undefined;
  // 不显示名称时，悬停图标显示名称和补充说明（如在哪个设备上播放）。
  const avatarTip = showNames ? null : info ? `${name}\n${info}` : name;

  const groupMenu: MenuItem = {
    label: inGroup ? t.main.moveToGroup : t.main.addToGroup,
    children: [
      ...groups
        .filter((g) => !(inGroup && g.id === placement.group.id))
        .map((g): MenuItem => ({ label: g.name, action: `group:${g.id}:${app.appId}` })),
      { separator: true },
      { label: t.common.newGroup, action: `new-group:${app.appId}` },
    ],
  };

  return (
    <motion.li
      ref={ref}
      // 只动画位置：用 transform 实现，不改变测得的内容高度。
      layout="position"
      layoutDependency={layoutKey}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: dragging ? 0.4 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={LIST_TRANSITION}
      // 点击显示 / 隐藏详情（滑块、按钮等控件除外）。
      data-details-row
      // 键盘 Alt+↑ / ↓ 调顺序时找到这一行，见 MainPage 的 `moveByKey`。
      data-app-id={app.appId}
      onClick={(e) =>
        !detailsDisabled &&
        toggleAppDetails(e, { app, alias: alias ?? null, running: true, lastSeen: null })
      }
      data-menu={menuData([
        { label: t.main.copyAppName, value: name },
        alias && { label: t.main.copyOriginalName, value: app.name },
        app.processName && { label: t.main.copyProcessName, value: app.processName },
        app.exePath && { label: t.common.copyPath, value: app.exePath },
        remember && { separator: true },
        remember &&
          !inGroup &&
          (placement.kind === "pinned"
            ? { label: t.common.unpin, action: `unpin:${app.appId}` }
            : { label: t.main.pin, action: `pin:${app.appId}` }),
        remember && groupMenu,
        remember && inGroup && { label: t.main.removeFromGroup, action: `ungroup:${app.appId}` },
        remember && { label: t.main.hide, action: `hide:${app.appId}` },
        remember && { separator: true },
        remember && { label: t.common.rename, action: `rename-app:${app.appId}` },
        remember && alias && { label: t.common.resetName, action: `reset-name:${app.appId}` },
        (ampOn || reduceOn || (remember && backgroundApps)) && { separator: true },
        remember &&
          ampApps &&
          (boost === undefined
            ? { label: t.amp.menuAdd, action: `amp-add:${app.appId}` }
            : { label: t.amp.remove, action: `amp-remove:${app.appId}` }),
        remember &&
          reduceApps &&
          (reduce === undefined
            ? { label: t.amp.reduceMenuAdd, action: `reduce-add:${app.appId}` }
            : { label: t.amp.reduceRemove, action: `reduce-remove:${app.appId}` }),
        // 两个功能在同一页，都开着时也只放一项。
        (ampOn || reduceOn) && { label: t.amp.menuOpenSettings, action: "open-amp" },
        remember &&
          backgroundApps &&
          (background === undefined
            ? { label: t.background.menuAdd, action: `background-add:${app.appId}` }
            : { label: t.background.remove, action: `background-remove:${app.appId}` }),
        { separator: true },
        { label: t.main.manageAllApps, action: "open-apps" },
      ])}
      className={cn(
        "group/app relative isolate rounded-lg px-2 py-row transition-colors",
        // 正在发声：浅色底，一眼就能找到。
        app.active ? "bg-primary/7 hover:bg-primary/11" : "hover:bg-accent/60",
      )}
    >
      <Ripple disabled={detailsDisabled} />
      {remember && (
        <Tooltip content={t.main.dragHint}>
          <span
            aria-hidden
            data-no-details
            onPointerDown={startDrag}
            className={cn(
              "absolute top-1/2 left-0 flex h-8 w-2.5 -translate-y-1/2 cursor-grab touch-none items-center justify-center",
              "text-muted-foreground/60 opacity-0 transition-opacity group-hover/app:opacity-100",
            )}
          >
            <GripVertical size={12} />
          </span>
        </Tooltip>
      )}
      {onRenameDone && (
        <RenameField
          label={t.main.appName}
          initial={name}
          placeholder={app.name}
          onDone={onRenameDone}
          className="absolute top-1.5 right-1 left-13 z-20"
        />
      )}
      <VolumeRow
        name={name}
        // 关掉“补充信息”时不显示；不显示名称时仍写在图标的悬停提示里。
        detail={showInfo ? info : undefined}
        hideName={!showNames}
        // 键盘：滑块上按 Enter 打开详情并进入这一行（↑ / ↓ / Tab 可到增幅条、静音按钮），
        // 再按 Enter 或 Esc 关闭详情、退回（见 src/lib/keyboard-nav.ts）。
        onEnter={(row) => {
          if (isEntered(row)) {
            leaveCard();
            closeAppDetails();
            return;
          }
          enterCard(row);
          const li = row.closest("[data-details-row]");
          if (detailsDisabled || !li) return;
          void commands.toggleAppDetails(
            { app, alias: alias ?? null, running: true, lastSeen: null },
            li.getBoundingClientRect().top,
          );
        }}
        onLeave={closeAppDetails}
        volume={app.volume}
        active={app.active}
        leading={
          remember ? (
            // 点击图标与点击这一行相同（不显示名称时只剩图标可点）；按住移动才开始拖动，
            // 所以平时不显示抓手光标，开始拖动后才显示（见 `DragBadge`）。
            <Tooltip content={avatarTip ?? t.main.dragHint}>
              <span onPointerDown={startDrag} className="block touch-none">
                <AppAvatar key={app.icon ?? ""} app={app} />
              </span>
            </Tooltip>
          ) : (
            <Tooltip content={avatarTip}>
              <span className="block">
                <AppAvatar key={app.icon ?? ""} app={app} />
              </span>
            </Tooltip>
          )
        }
        scrollAreaRef={scrollAreaRef}
        // 不显示名称时行尾小图标一律不显示，各行音量条一样长。
        trailing={
          showNames && (
            <>
              {app.boostFailed && (
                <Tooltip content={t.amp.boostFailed}>
                  <TriangleAlert size={12} aria-label={t.amp.boostFailed} className="text-warning" />
                </Tooltip>
              )}
              {app.background && (
                <Tooltip content={backgroundTip}>
                  {/* 静音用带星星的月亮，调低用月亮。 */}
                  {background?.action === "lower" ? (
                    <Moon size={12} aria-label={backgroundTip} className="text-muted-foreground/70" />
                  ) : (
                    <MoonStar size={12} aria-label={backgroundTip} className="text-muted-foreground/70" />
                  )}
                </Tooltip>
              )}
              {placement.kind === "pinned" && (
                <Pin size={11} aria-label={t.main.pinned} className="text-muted-foreground/70" />
              )}
            </>
          )
        }
        onVolumeChange={(v, fade) => setAppVolume(app.appId, v, fade)}
        // 分组内的应用单独调节结束时，记下它在组音量 100% 时的音量（调节期间不写设置文件）。
        onVolumeCommit={
          placement.kind === "group"
            ? (v) => void setMemberVolume(placement.group.id, app.appId, v)
            : undefined
        }
        onMuteChange={(m, fade) => setAppMute(app.appId, m, fade)}
        below={
          boost !== undefined ? (
            <BoostBar
              label={fmt(t.amp.boostLabel, { name })}
              value={boost}
              max={boostMax}
              onChange={(v) => previewAmpLevel("boost", app.appId, v)}
              onCommit={(v) => void commitAmpLevel("boost", app.appId, v)}
              bubble={!showNames}
            />
          ) : (
            reduce !== undefined && (
              <BoostBar
                kind="reduce"
                label={fmt(t.amp.reduceLabel, { name })}
                value={reduce}
                onChange={(v) => previewAmpLevel("reduce", app.appId, v)}
                onCommit={(v) => void commitAmpLevel("reduce", app.appId, v)}
                bubble={!showNames}
              />
            )
          )
        }
      />
    </motion.li>
  );
});

/** 在 `ids` 里把 `id` 与 `step` 方向上最近的一个看得见（`shown`）的项交换，返回新顺序；已在一端时为 `null`。 */
export function swapWithNeighbour(
  ids: string[],
  id: string,
  step: number,
  shown: (id: string) => boolean,
): string[] | null {
  const i = ids.indexOf(id);
  if (i < 0) return null;
  for (let j = i + step; j >= 0 && j < ids.length; j += step) {
    if (!shown(ids[j])) continue;
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  }
  return null;
}

/**
 * 拖动时标出可以放下的位置：平时是浅色虚线框，光标经过时变为强调色，并显示“松手…”提示。
 * 提示显示在框内居中的小标签上，不与下面的文字重叠。
 */
function DropHint({ active, label }: { active: boolean; label?: string }) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed transition-colors",
        active ? "border-primary bg-primary/10" : "border-muted-foreground/25",
      )}
    >
      {active && label && (
        <span className="rounded-md bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground shadow-sm">
          {label}
        </span>
      )}
    </div>
  );
}

/**
 * 一个分组：标题行（折叠按钮、名称、组音量）和展开后的组内应用。
 * 组音量按比例缩放组内应用：各应用音量 = 它在组音量 100% 时的音量 × 组音量。
 *
 * 用 `memo`（比较方法见 `sameGroupProps`）：调其他应用的音量、拖动应用时跳过重新渲染。
 */
export const GroupItem = memo(function GroupItem({
  group,
  apps,
  groups,
  aliases,
  renaming,
  onRenameDone,
  scrollAreaRef,
  dragAppId,
  dropActive,
  onDragStart,
  hiddenCount,
  layoutKey,
  ref,
}: {
  group: AppGroup;
  /** 组内正在运行的应用。 */
  apps: AppAudio[];
  groups: AppGroup[];
  aliases: Map<string, string>;
  /** 正在重命名的对象：分组本身或组内某个应用。 */
  renaming: Renaming | null;
  onRenameDone: (name: string | null) => void;
  scrollAreaRef: RefObject<HTMLElement | null>;
  /** 正在拖动的应用，没有拖动时为 `null`。 */
  dragAppId: string | null;
  /** 拖动的应用正停在这个分组上。 */
  dropActive: boolean;
  /** `useAppDrag` 的 `start`。 */
  onDragStart: (
    appId: string,
    name: string,
    from: Placement["kind"],
    e: React.PointerEvent,
  ) => void;
  /** 组内被隐藏的应用数。 */
  hiddenCount: number;
  /** 列表结构（见 MainPage 的 `layoutKey`），变化时才测量位置、播放位置动画。 */
  layoutKey: string;
  ref?: Ref<HTMLLIElement>;
}) {
  const setGroupVolume = useAudioStore((s) => s.setGroupVolume);
  const setGroupMute = useAudioStore((s) => s.setGroupMute);
  const updateGroup = useSettingsStore((s) => s.updateGroup);

  const running = group.apps.filter((m) => apps.some((a) => a.appId === m.appId));
  // 如“2 个应用，1 个已隐藏，1 个正在运行”；空分组为空字符串。
  const summary =
    group.apps.length === 0
      ? ""
      : fmt(t.common.appCount, { count: group.apps.length }) +
        (hiddenCount > 0 ? fmt(t.main.groupHidden, { count: hiddenCount }) : "") +
        (running.length < group.apps.length ? fmt(t.main.groupRunning, { count: running.length }) : "");
  const muted = apps.length > 0 && apps.every((a) => a.volume.muted);
  const active = apps.some((a) => a.active);
  const dragging = dragAppId !== null;
  const isSource = dragging && group.apps.some((m) => m.appId === dragAppId);
  // 拖动组滑块时本地记下组音量，松手后才写入设置（设置每次保存都会写文件）。
  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const groupVolume = dragVolume ?? group.volume;
  const membersRef = useRef<HTMLDivElement>(null);
  // 组内应用的位置：保持同一个对象，组内应用才能跳过重新渲染（见 `AppItem`）。
  const placement = useMemo((): Placement => ({ kind: "group", group }), [group]);

  return (
    <motion.li
      ref={ref}
      layout="position"
      layoutDependency={layoutKey}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={LIST_TRANSITION}
      data-drop={`group:${group.id}`}
      data-group-id={group.id}
      // 点击卡片等同于点击左侧的展开按钮：控件、组内应用行、选择文字时除外。
      onClick={(e) => {
        const target = e.target as Element;
        if (
          target.closest("button, input, a, [role='slider'], [data-no-details], [data-details-row]") ||
          window.getSelection()?.isCollapsed === false
        ) {
          return;
        }
        void updateGroup(group.id, { expanded: !group.expanded });
      }}
      data-menu={menuData([
        { label: group.expanded ? t.main.collapse : t.main.expand, action: `toggle-group:${group.id}` },
        { label: t.common.rename, action: `rename-group:${group.id}` },
        { separator: true },
        { label: t.main.dissolveGroup, action: `delete-group:${group.id}` },
      ])}
      className={cn(
        "relative isolate rounded-lg border border-border/70 px-2 py-row",
        active && "bg-primary/5",
      )}
    >
      {/* 点击卡片（含展开按钮）时整张卡片显示波纹。 */}
      <Ripple disabled={dragging} />
      {dragging && !isSource && <DropHint active={dropActive} label={t.main.dropIntoGroup} />}
      {renaming?.kind === "group" && renaming.id === group.id && (
        <RenameField
          label={t.main.groupName}
          initial={group.name}
          onDone={onRenameDone}
          className="absolute top-1.5 right-1 left-13 z-20"
        />
      )}
      <VolumeRow
        name={group.name}
        // 应用数写在右侧图标前面，完整说明悬停箭头或名称时显示；空分组仍在下面一行提示怎么加入应用。
        nameTitle={summary ? `${group.name}\n${summary}` : undefined}
        detail={
          !summary && (
            // 放不下时跑马灯滚动显示，不截断。
            <p className="flex text-xs text-muted-foreground">
              <OverflowText>{t.main.groupEmpty}</OverflowText>
            </p>
          )
        }
        volume={{ volume: groupVolume, muted }}
        // 键盘：滑块上按 Enter 与点击卡片相同，展开 / 折叠。
        onEnter={() => void updateGroup(group.id, { expanded: !group.expanded })}
        active={active}
        leading={
          <Tooltip content={summary}>
            <button
              type="button"
              aria-label={fmt(group.expanded ? t.main.collapseGroup : t.main.expandGroup, {
                name: group.name,
              })}
              aria-expanded={group.expanded}
              data-ripple-through
              onClick={() => void updateGroup(group.id, { expanded: !group.expanded })}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <ChevronRight
                size={16}
                className={cn("transition-transform duration-150", group.expanded && "rotate-90")}
              />
            </button>
          </Tooltip>
        }
        trailing={
          <span className="flex items-center gap-0.5 text-muted-foreground/70">
            {group.apps.length > 0 && (
              // 数字没有下伸部分，按行高居中时字形比图标偏上约半像素，往下挪一点与图标上下居中。
              <span aria-hidden className="translate-y-[0.05em] text-11 tabular-nums">
                {group.apps.length}
              </span>
            )}
            <LayoutGrid size={11} aria-label={t.main.group} />
          </span>
        }
        scrollAreaRef={scrollAreaRef}
        onVolumeChange={(volume, fade) => {
          setDragVolume(volume);
          setGroupVolume(
            running.map((m) => [m.appId, m.fullVolume]),
            volume,
            fade,
          );
        }}
        onVolumeCommit={(volume) => {
          void updateGroup(group.id, { volume });
          setDragVolume(null);
        }}
        onMuteChange={(m, fade) =>
          setGroupMute(
            running.map((a) => a.appId),
            m,
            fade,
          )
        }
      />
      {/* 展开 / 折叠：高度从 0 到自然高度，下面的行随之平滑移动，不会与展开的内容重叠。 */}
      <AnimatePresence initial={false}>
        {group.expanded && apps.length > 0 && (
          <motion.div
            key="members"
            ref={membersRef}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={LIST_TRANSITION}
            onAnimationStart={(target) => {
              // 按动画目标判断方向：折叠时退出动画用的是最后一次渲染的闭包，group.expanded 仍为 true。
              // 从当前高度（中途反向时不为 0 或完整高度）变到 0，或变到完整高度 scrollHeight。
              const el = membersRef.current;
              if (!el) return;
              const collapsing =
                typeof target === "object" && "height" in target && target.height === 0;
              const delta = collapsing ? -el.offsetHeight : el.scrollHeight - el.offsetHeight;
              if (delta !== 0) announceHeightAnimation(delta, LIST_TRANSITION.duration * 1000);
            }}
            className="overflow-hidden"
          >
            <ul className="flex flex-col gap-row-gap border-l border-border/70 pt-row-gap pl-2">
              <AnimatePresence initial={false} mode="popLayout">
                {apps.map((app) => (
                  <AppItem
                    key={app.appId}
                    app={app}
                    alias={aliases.get(app.appId)}
                    onRenameDone={
                      renaming?.kind === "app" && renaming.id === app.appId
                        ? onRenameDone
                        : undefined
                    }
                    placement={placement}
                    groups={groups}
                    scrollAreaRef={scrollAreaRef}
                    dragging={dragAppId === app.appId}
                    detailsDisabled={dragging || renaming !== null}
                    onDragStart={onDragStart}
                  />
                ))}
              </AnimatePresence>
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}, sameGroupProps);

/**
 * `GroupItem` 的 `memo` 比较：组内应用（`apps`）每次都是新数组，逐个比较其中的应用对象；
 * 其他属性直接比较，传进来时都要保持不变（`aliases` 缓存、`onRenameDone` 用同一个函数）。
 */
function sameGroupProps<P extends { apps: AppAudio[] }>(prev: P, next: P): boolean {
  for (const key of Object.keys(next) as (keyof P)[]) {
    if (key !== "apps" && !Object.is(prev[key], next[key])) return false;
  }
  return prev.apps.length === next.apps.length && prev.apps.every((a, i) => a === next.apps[i]);
}

/** 拖动时出现的置顶区。 */
export function PinnedDropZone({ drag }: { drag: DragState }) {
  const active = sameTarget(drag.target, { kind: "pinned" });
  return (
    <li
      data-drop="pinned"
      className="relative flex h-10 items-center justify-center gap-1 text-xs text-muted-foreground"
    >
      {!active && (
        <>
          <Pin size={12} />
          {t.main.dropToPin}
        </>
      )}
      <DropHint active={active} label={t.main.releaseToPin} />
    </li>
  );
}

/** 跟随光标的小标签，显示正在拖动的应用；落在普通区域时提示“松手放回列表”。 */
export function DragBadge({ drag }: { drag: DragState }) {
  const ref = useRef<HTMLDivElement>(null);
  // 跟随光标时直接改位置，不经过 React：拖动状态只在放下位置变化时更新（见 `useAppDrag`）。
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = (x: number, y: number) => {
      el.style.left = `${x + 12}px`;
      el.style.top = `${y + 12}px`;
    };
    place(drag.x, drag.y);
    const onMove = (e: PointerEvent) => place(e.clientX, e.clientY);
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [drag.x, drag.y]);
  // 拖动期间光标在哪里都显示为抓手，见 index.css 的 [data-app-dragging]。
  useEffect(() => {
    document.documentElement.dataset.appDragging = "";
    return () => {
      delete document.documentElement.dataset.appDragging;
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed z-50 max-w-48 truncate rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
    >
      <span className="font-medium">{drag.name}</span>
      {drag.target?.kind === "list" && drag.from !== "list" && (
        <span className="text-muted-foreground">{t.main.releaseToList}</span>
      )}
    </div>
  );
}
