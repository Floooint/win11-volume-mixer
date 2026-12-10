import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderPlus,
  GripVertical,
  LayoutGrid,
  Moon,
  MoonStar,
  Phone,
  Pin,
  TriangleAlert,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type ReactNode,
  type Ref,
  type RefObject,
  memo,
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
  type AudioSnapshot,
  commands,
  events,
  type FavoriteOutput,
  type OutputAlias,
  type OutputButtonStyle,
  type OutputDevice,
  type OutputRole,
  type PinMode,
  type SavedApp,
  type SavedOutput,
  type Scene,
  type SceneApp,
} from "@/bindings";
import { Settings as SettingsIcon } from "@/components/animate-ui/icons/settings";
import { VolumeOff } from "@/components/animate-ui/icons/volume-off";
import { AppAvatar } from "@/components/AppAvatar";
import { IconButton } from "@/components/IconButton";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { MainPageSkeleton } from "@/components/Skeleton";
import { BUTTON_STYLES, FavoriteIcon, OutputPicker, SelectionPill } from "@/components/OutputPicker";
import { OverflowText } from "@/components/OverflowText";
import { PlayingIcon } from "@/components/PlayingIcon";
import { UndoToast } from "@/components/UndoToast";
import { BoostBar } from "@/components/BoostBar";
import { VolumeRow } from "@/components/VolumeRow";
import { type DragState, type DropTarget, sameTarget, useAppDrag } from "@/hooks/use-app-drag";
import { announceHeightAnimation, useFitWindowHeight } from "@/hooks/use-fit-window-height";
import { type MenuItem, menuData, onMenuAction } from "@/lib/context-menu";
import {
  closeAppDetails,
  closeAppDetailsOnPointerDown,
  soundCount,
  toggleAppDetails,
} from "@/lib/app-details";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { enterCard, isEntered, leaveCard } from "@/lib/keyboard-nav";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/audio";
import { AMP_BOOST_MIN, ampBoostMax, useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";

const PIN_MODES: Record<PinMode, { next: PinMode; label: string }> = {
  normal: { next: "pinned", label: t.main.pinNormal },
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
  // 隐藏图钉时设置页把后端恢复为正常，这里的状态不会跟着变；重新显示时再读一次。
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
        <button
          type="button"
          onClick={() => void answer(false)}
          className="relative isolate rounded-md border border-border bg-card px-3 py-1 text-xs hover:bg-accent"
        >
          <Ripple />
          {t.main.autostartLater}
        </button>
        <button
          type="button"
          onClick={() => void answer(true)}
          className="relative isolate rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
        >
          <Ripple />
          {t.main.autostartEnable}
        </button>
      </div>
    </section>
  );
}

/**
 * 系统音量。点击这一块（滑块、静音按钮、音量数字除外）弹出输出设备列表，切换后收起；
 * 列表中不显示设置里隐藏的设备（正在播放或通话的设备除外）。没有可切换的设备时不弹出。
 *
 * 列表是浮在卡片上方（置顶时在下方）的浮层，不改变窗口高度：展开时若让窗口跟着变高，
 * 窗口每帧都要重排 WebView，动画会卡顿，内容区还会短暂露出空白。
 * 点击列表外、按 Esc 或窗口失焦时收起。
 *
 * 用 `memo`：调应用音量、拖动应用时主面板每次都重新渲染，总音量的数据没变就跳过。
 */
const MasterSection = memo(function MasterSection({
  device,
  outputs,
  atBottom,
  renaming,
  onRenameDone,
  onVolumeChange,
  onMuteChange,
}: {
  device: NonNullable<AudioSnapshot["device"]>;
  outputs: OutputDevice[];
  atBottom: boolean;
  /** 正在重命名的设备（右键设备“重命名”）。 */
  renaming: string | null;
  onRenameDone: (name: string | null) => void;
  onVolumeChange: (volume: number, fade: boolean) => void;
  onMuteChange: (muted: boolean, fade: boolean) => void;
}) {
  const setDefaultOutput = useAudioStore((s) => s.setDefaultOutput);
  const favorites = useSettingsStore((s) => s.settings?.favoriteOutputs ?? NO_FAVORITES);
  const outputRow = useSettingsStore((s) => s.settings?.outputRow ?? "name");
  const showTitle = useSettingsStore((s) => s.settings?.showMasterTitle ?? true);
  // 选了常用设备但还没有常用设备时，照常显示设备名。
  const quick = outputRow === "favorites" && favorites.length > 0;
  const buttonStyle = useSettingsStore((s) => s.settings?.outputButtonStyle ?? "segmented");
  const compact = quick && buttonStyle === "compact";
  const hiddenOutputs = useSettingsStore((s) => s.settings?.hiddenOutputs ?? NO_OUTPUTS);
  // 整体增幅 / 整体减小模式下，总音量下方显示整体增幅条 / 减小条（两边不能都是整体）。
  const overallBoost = useSettingsStore((s) =>
    s.settings?.ampEnabled && s.settings.ampMode === "overall" ? s.settings.ampOverallBoost : null,
  );
  const overallReduce = useSettingsStore((s) =>
    s.settings?.reduceEnabled && s.settings.reduceMode === "overall"
      ? s.settings.reduceOverallPercent
      : null,
  );
  const boostMax = useSettingsStore((s) => (s.settings ? ampBoostMax(s.settings) : AMP_BOOST_MIN));
  const previewAmpLevel = useSettingsStore((s) => s.previewAmpLevel);
  const commitAmpLevel = useSettingsStore((s) => s.commitAmpLevel);
  const outputAliases = useSettingsStore((s) => s.settings?.outputAliases ?? NO_OUTPUT_ALIASES);
  const aliases = new Map(outputAliases.map((a) => [a.id, a.alias]));
  const deviceName = aliases.get(device.id) ?? device.name;
  // 常用设备选过的图标。不开快捷切换时也用在设备名前和设备列表中，与重命名一样处处生效。
  const icons = new Map(favorites.flatMap((f) => (f.icon ? [[f.id, f.icon] as const] : [])));
  const [open, setOpen] = useState(false);
  /** 浮层最大高度：不超出窗口，放不下时在浮层内滚动。 */
  const [maxHeight, setMaxHeight] = useState<number>();
  const sectionRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const hidden = new Set(hiddenOutputs.map((o) => o.id));
  const visible = outputs.filter(
    (o) => o.id === device.id || o.isCommunications || !hidden.has(o.id),
  );
  const current = outputs.find((o) => o.id === device.id);
  // 通话设备不受隐藏影响，与当前设备不同时也算可切换（可在“…”中改回）。
  const canPick = visible.length > 1;
  const shown = open && canPick;

  // 打开期间设备被拔出、只剩一个设备时收起，否则之后插回设备时会自己弹出。
  useEffect(() => {
    if (!canPick) setOpen(false);
  }, [canPick]);

  // 键盘：列表打开时焦点移到当前设备，↑ / ↓ 在设备之间移动（见 src/lib/keyboard-nav.ts），Enter 切换，Esc 关闭。
  // 重命名时焦点在输入框里。用鼠标打开时不显示焦点环（焦点从没有焦点环的按钮移过来）。
  useEffect(() => {
    if (!shown || renaming) return;
    sectionRef.current
      ?.querySelector<HTMLElement>("[data-nav='device'][data-current] button")
      ?.focus();
  }, [shown, renaming]);

  // 窗口高度随应用增减变化，打开期间也要重新计算。
  useLayoutEffect(() => {
    if (!shown) return;
    const update = () => {
      const rect = sectionRef.current?.getBoundingClientRect();
      if (!rect) return;
      // 以面板为界：窗口里面板以外的部分不显示。
      const panel = sectionRef.current?.closest("[data-panel]")?.getBoundingClientRect();
      const top = panel?.top ?? 0;
      const bottom = panel?.bottom ?? window.innerHeight;
      setMaxHeight(Math.max(0, atBottom ? rect.top - top - 12 : bottom - rect.bottom - 12));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [shown, atBottom]);

  // 右键“重命名”：在列表中对应的行上输入（当前设备在列表打不开时在卡片上输入）。
  useEffect(() => {
    if (renaming) setOpen(true);
  }, [renaming]);

  // 重命名期间不监听：点击别处时先由输入框失焦完成重命名，之后再点才收起。
  useEffect(() => {
    if (!shown || renaming) return;
    const close = () => setOpen(false);
    const onPointerDown = (e: PointerEvent) => {
      if (!sectionRef.current?.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 只关列表，不收起主窗口（见 main.tsx）。
      e.preventDefault();
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [shown, renaming]);

  // 列表在上方（面板贴底）时放在卡片前面，Tab 顺序与看到的上下顺序一致。
  const list = (
    <AnimatePresence>
      {shown && (
        <motion.div
          initial={{ opacity: 0, y: atBottom ? 6 : -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: atBottom ? 6 : -6, scale: 0.98 }}
          transition={{ duration: 0.12, ease: [0.33, 1, 0.68, 1] }}
          style={{ transformOrigin: atBottom ? "bottom" : "top", maxHeight }}
          // 右键设备行时复制该设备名，不用外层的“复制设备名”（当前设备）。
          data-menu={menuData([])}
          className={cn(
            "absolute inset-x-0 z-40 overflow-y-auto rounded-xl border border-border",
            "scroll-area bg-popover p-1 text-popover-foreground shadow-lg",
            atBottom ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          <OutputPicker
            outputs={visible}
            aliases={aliases}
            icons={icons}
            renaming={renaming}
            renameField={(output) => (
              <RenameField
                label={t.common.deviceName}
                initial={aliases.get(output.id) ?? output.name}
                placeholder={output.name}
                onDone={onRenameDone}
                className="absolute inset-x-0 top-0.5 z-20"
              />
            )}
            onSelect={(deviceId, role) => {
              // 只切换通话设备时，当前设备不变，列表保持打开。
              if (role !== "communications") {
                setOpen(false);
                triggerRef.current?.focus();
              }
              if (role !== "none") void setDefaultOutput(deviceId, role);
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );

  const quickSwitchBar = quick && (
    <QuickSwitchBar
      buttonStyle={buttonStyle}
      favorites={favorites}
      outputs={outputs}
      aliases={aliases}
      deviceName={deviceName}
      canPick={canPick}
      open={shown}
      triggerRef={triggerRef}
      onToggleList={() => setOpen(!open)}
      onSelect={(deviceId) => {
        const output = outputs.find((o) => o.id === deviceId);
        // 已同时用于播放和通话时不再设置（避免系统重建一次设备）。
        if (output && !(output.isDefault && output.isCommunications)) {
          void setDefaultOutput(deviceId, "all");
        }
      }}
    />
  );

  // 标题下方的设备行：常用设备按钮（紧凑图标放在标题行右侧，不在这里）、设备名，或不显示。
  const deviceRow = quick ? (
    compact ? null : quickSwitchBar
  ) : outputRow === "hidden" ? null : (
    <button
      ref={triggerRef}
      type="button"
      disabled={!canPick}
      aria-expanded={shown}
      aria-haspopup="true"
      aria-label={fmt(t.main.outputTrigger, { name: deviceName })}
      onClick={() => setOpen(!open)}
      className={cn(
        "-mx-1 flex max-w-full items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground",
        "hover:text-foreground disabled:pointer-events-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}
    >
      {current && (
        <FavoriteIcon
          icon={icons.get(current.id) ?? null}
          kind={current.kind}
          className="size-3.5"
        />
      )}
      <OverflowText>{deviceName}</OverflowText>
      {canPick && (
        <ChevronDown
          size={14}
          className={cn(
            "shrink-0 transition-transform duration-150",
            // 浮层在上方时，展开前箭头朝上。
            atBottom !== shown && "rotate-180",
          )}
        />
      )}
    </button>
  );

  return (
    <section
      ref={sectionRef}
      // 主窗口打开时焦点放到总音量滑块上（见 main.tsx）。
      data-master-volume
      data-menu={menuData([
        { label: t.common.copyDeviceName, value: device.name },
        { separator: true },
        { label: t.main.renameDevice, action: `rename-output:${device.id}` },
        aliases.has(device.id) && {
          label: t.common.resetName,
          action: `reset-output-name:${device.id}`,
        },
        { separator: true },
        { label: t.main.openDeviceList, action: "open-device-list" },
        { label: t.settings.openSettings, action: "open-settings" },
      ])}
      // 压在应用列表上面（见 MainPage 的滚动区）。
      className="relative z-10 mx-3"
    >
      {atBottom && list}
      <div
        // 点在滑块、按钮、输入框上时不弹出。快捷切换时由“其他”按钮打开列表。
        onClick={(e) => {
          if (
            quick ||
            !canPick ||
            (e.target as Element).closest("[data-no-details], button, input")
          ) {
            return;
          }
          setOpen(!open);
        }}
        className={cn(
          "relative isolate rounded-xl border border-border bg-card px-3 py-card transition-shadow",
          canPick && !quick && "cursor-pointer hover:shadow-[0_1px_6px_rgb(0_0_0/0.06)]",
        )}
      >
        <Ripple disabled={quick || !canPick} />
        {renaming === device.id && !shown && (
          <RenameField
            label={t.common.deviceName}
            initial={deviceName}
            placeholder={device.name}
            onDone={onRenameDone}
            className="absolute inset-x-3 top-2 z-20"
          />
        )}
        <VolumeRow
          name={t.common.masterVolume}
          // 紧凑图标放在标题行右侧，音量数字挪到滑块后面。
          trailing={compact && quickSwitchBar}
          valueAfterSlider={compact}
          // 总音量的数字一直显示，应用的只在悬停时显示。
          valueAlwaysVisible
          // 不显示标题时，设备行（或紧凑图标前的空位）移到标题的位置；设备行也不显示时整行去掉，
          // 数字和应用不显示名称时一样改为拖柄上方的气泡。
          heading={showTitle ? undefined : (deviceRow ?? <span />)}
          detail={showTitle && deviceRow}
          hideName={!showTitle && !deviceRow && !compact}
          volume={device.master}
          // 键盘：滑块上按 Enter 打开设备列表；快捷切换时进入这一行，在设备按钮之间移动（见 src/lib/keyboard-nav.ts）。
          onEnter={!quick && canPick ? () => setOpen(!open) : undefined}
          onVolumeChange={onVolumeChange}
          onMuteChange={onMuteChange}
          onVolumeCommit={() => void commands.playVolumeFeedback()}
          below={
            overallBoost !== null ? (
              <BoostBar
                label={t.amp.overallBoost}
                value={overallBoost}
                max={boostMax}
                onChange={(v) => previewAmpLevel("boost", null, v)}
                onCommit={(v) => void commitAmpLevel("boost", null, v)}
              />
            ) : (
              overallReduce !== null && (
                <BoostBar
                  kind="reduce"
                  label={t.amp.overallReduce}
                  value={overallReduce}
                  onChange={(v) => previewAmpLevel("reduce", null, v)}
                  onCommit={(v) => void commitAmpLevel("reduce", null, v)}
                />
              )
            )
          }
        />
      </div>
      {!atBottom && list}
    </section>
  );
});

/**
 * 输出设备快捷切换（设置中开启后代替设备名）：每个常用设备一个按钮，点击同时用于播放和通话，
 * 右键可只用于播放或通话。当前播放设备高亮；通话设备是另一个时，它的按钮带电话角标。
 * 未连接的设备置灰、不可点，位置不变。最后的 ⋯ 打开完整的设备列表，
 * 当前设备不在常用设备中时 ⋯ 高亮。样式见 `BUTTON_STYLES`。
 */
function QuickSwitchBar({
  buttonStyle,
  favorites,
  outputs,
  aliases,
  deviceName,
  canPick,
  open,
  triggerRef,
  onToggleList,
  onSelect,
}: {
  buttonStyle: OutputButtonStyle;
  favorites: FavoriteOutput[];
  outputs: OutputDevice[];
  aliases: Map<string, string>;
  /** 当前设备的显示名称。 */
  deviceName: string;
  /** 有其他设备可选，“其他”可用。 */
  canPick: boolean;
  open: boolean;
  triggerRef: Ref<HTMLButtonElement>;
  onToggleList: () => void;
  onSelect: (deviceId: string) => void;
}) {
  const currentIsFavorite = favorites.some((f) => outputs.find((o) => o.id === f.id)?.isDefault);
  const compact = buttonStyle === "compact";
  const look = BUTTON_STYLES[buttonStyle];
  // 紧凑样式只有图标。两项都关闭时（只可能来自手动编辑设置文件）仍显示名称，按钮不会是空的。
  const nameSetting = useSettingsStore((s) => s.settings?.outputButtonName ?? true);
  const iconSetting = useSettingsStore((s) => s.settings?.outputButtonIcon ?? true);
  const showName = !compact && nameSetting;
  const showIcon = compact || iconSetting || !showName;
  const showMore = useSettingsStore((s) => s.settings?.outputMoreButton ?? true);
  const buttons = favorites.map((favorite) => {
        const output = outputs.find((o) => o.id === favorite.id);
        const name = aliases.get(favorite.id) ?? favorite.name;
        const current = output?.isDefault ?? false;
        const callOnly = !!output && output.isCommunications && !output.isDefault;
        const hint = !output
          ? fmt(t.main.deviceNotConnected, { name })
          : callOnly
            ? fmt(t.main.deviceCallOnly, { name })
            : current
              ? fmt(t.main.deviceCurrent, { name })
              : name;
        return (
          <Tooltip key={favorite.id} content={hint}>
            <button
              type="button"
              aria-pressed={current}
              data-on={current || undefined}
              // 未连接时用 aria-disabled：禁用的按钮收不到悬停，看不到说明。
              aria-disabled={!output}
              aria-label={hint}
              onClick={() => output && onSelect(output.id)}
              data-menu={menuData(
                output
                  ? [
                      { label: t.common.copyDeviceName, value: output.name },
                      { separator: true },
                      !output.isDefault && {
                        label: t.common.defaultOnly,
                        action: `output-role:default:${output.id}`,
                      },
                      !output.isCommunications && {
                        label: t.common.communicationsOnly,
                        action: `output-role:communications:${output.id}`,
                      },
                      { separator: true },
                      { label: t.main.openDeviceList, action: "open-device-list" },
                    ]
                  : [{ label: t.main.openDeviceList, action: "open-device-list" }],
              )}
              className={cn(
                "relative isolate flex items-center justify-center gap-1 text-xs transition-colors",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                look.button,
                // 显示名称时平分宽度；只显示图标时不拉伸，挨着排列。
                !compact && (showName ? "min-w-0 flex-1 px-2" : "w-9 shrink-0"),
                current ? look.on : look.off,
                !output && "cursor-default opacity-40 hover:bg-transparent hover:text-muted-foreground",
              )}
            >
              <Ripple />
              {showIcon && (
                <FavoriteIcon
                  icon={favorite.icon}
                  kind={output?.kind}
                  className={compact ? undefined : "size-3.5"}
                />
              )}
              {showName && <OverflowText title={null}>{name}</OverflowText>}
              {callOnly && (
                <Phone
                  size={9}
                  aria-hidden
                  className="absolute -top-1 -right-1 box-content rounded-full bg-primary p-0.5 text-primary-foreground"
                />
              )}
            </button>
          </Tooltip>
        );
  });
  return (
    <div
      role="group"
      aria-label={t.main.quickSwitchGroup}
      // 紧凑样式在标题行中，上下各收 2px，标题行不因按钮变高。中文字形在行高里偏下，
      // 按行框居中时图标看起来比“总音量”高约 1px（截图实测），整体下移 1px 对齐文字。
      className={cn("flex items-center gap-1", compact ? "-my-0.5 translate-y-px" : "mt-1")}
    >
      <div className={cn("group/pill", look.group)}>
        <SelectionPill className={look.pill} />
        {buttons}
      </div>
      {/* “⋯”可在设置中隐藏，隐藏后从托盘右键菜单切换其他设备。 */}
      {showMore && <Tooltip content={
          currentIsFavorite ? t.main.allDevices : fmt(t.main.currentDeviceIs, { name: deviceName })
        }>
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-haspopup="true"
          aria-pressed={!currentIsFavorite}
          disabled={!canPick}
          aria-label={
            currentIsFavorite
              ? t.main.otherDevices
              : fmt(t.main.otherDevicesCurrent, { name: deviceName })
          }
          onClick={onToggleList}
          // 只有图标、没有边框，不抢常用设备按钮的注意力；当前设备不在常用设备中时用强调色标出。
          className={cn(
            "relative isolate flex size-7 shrink-0 items-center justify-center rounded-pill transition-colors",
            !compact && "ml-auto",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40",
            currentIsFavorite
              ? "text-muted-foreground hover:bg-accent hover:text-foreground"
              : "bg-primary/12 text-primary hover:bg-primary/18",
            open && "bg-accent text-foreground",
          )}
        >
          <Ripple />
          <Ellipsis size={16} aria-hidden />
        </button>
      </Tooltip>}
    </div>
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
const NO_OUTPUTS: SavedOutput[] = [];
const NO_OUTPUT_ALIASES: OutputAlias[] = [];
const NO_FAVORITES: FavoriteOutput[] = [];

/** 列表动画的时长与曲线，与窗口高度动画（animation.rs 的 RESIZE）一致。 */
const LIST_TRANSITION = { duration: 0.18, ease: [0.33, 1, 0.68, 1] } as const;

/** 能否置顶 / 隐藏 / 分组：以 PID 标识的应用重启后标识会变，不写入设置。 */
function canRemember(appId: string) {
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
type Placement = { kind: "pinned" } | { kind: "group"; group: AppGroup } | { kind: "list" };
const PINNED: Placement = { kind: "pinned" };
const LISTED: Placement = { kind: "list" };

/**
 * 一个应用。出现时淡入，退出时原地淡出（`popLayout` 下立即让出位置，列表高度只变化一次，
 * 由窗口高度动画过渡），位置变化时平滑移动。`ref` 由 `AnimatePresence` 使用。
 * 悬停时左侧出现拖动手柄，可拖到置顶区、分组或普通区域（只从手柄开始拖动，不影响音量滑块）。
 *
 * 用 `memo`：调一个应用的音量时整个列表都会重新渲染，其他应用的数据没变就跳过（应用多时拖动
 * 滑块明显卡顿）。传进来的对象和函数都要保持不变：位置用 `PINNED` / `LISTED` 或分组里缓存的值。
 */
const AppItem = memo(function AppItem({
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
            : { label: t.amp.menuRemove, action: `amp-remove:${app.appId}` }),
        ampOn && { label: t.amp.menuOpenSettings, action: "open-amp" },
        remember &&
          reduceApps &&
          (reduce === undefined
            ? { label: t.amp.reduceMenuAdd, action: `reduce-add:${app.appId}` }
            : { label: t.amp.reduceMenuRemove, action: `reduce-remove:${app.appId}` }),
        reduceOn && { label: t.amp.reduceMenuOpenSettings, action: "open-amp" },
        remember &&
          backgroundApps &&
          (background === undefined
            ? { label: t.background.menuAdd, action: `background-add:${app.appId}` }
            : { label: t.background.menuRemove, action: `background-remove:${app.appId}` }),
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
        // 不显示名称时行尾小图标一律不显示，各行音量条一样长（2026-12-10 用户要求）。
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
                  {/* 静音用带星星的月亮，调低用月亮（2026-12-10 用户选定）。 */}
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
function swapWithNeighbour(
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
const GroupItem = memo(function GroupItem({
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
function PinnedDropZone({ drag }: { drag: DragState }) {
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
function DragBadge({ drag }: { drag: DragState }) {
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

/** 正在重命名的分组、应用或场景。 */
type Renaming = { kind: "group" | "app" | "scene" | "output"; id: string };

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
function ScenesBar({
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

/** 与后端 `config::MAX_ALIAS_CHARS` 一致。 */
const MAX_NAME_CHARS = 40;

/**
 * 重命名输入框，覆盖在分组或应用的名称处。回车或失焦完成，Esc 取消。
 * 完成时交出去掉首尾空白的名称（可能为空），取消时交出 `null`。
 */
function RenameField({
  label,
  initial,
  placeholder,
  onDone,
  className,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  onDone: (name: string | null) => void;
  className?: string;
}) {
  const [name, setName] = useState(initial);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  // 重命名的对象消失（如应用退出）时输入框随之卸载，收不到失焦事件：卸载时按失焦处理，保存已输入的名称。
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const latest = useRef({ name, onDone });
  latest.current = { name, onDone };
  useEffect(() => {
    const el = inputRef.current;
    return () => {
      // StrictMode 的模拟卸载不会移除元素，只在元素真的离开页面时保存。
      setTimeout(() => {
        if (done.current || !el || el.isConnected) return;
        done.current = true;
        latest.current.onDone(latest.current.name.trim());
      });
    };
  }, []);
  return (
    <input
      ref={inputRef}
      autoFocus
      aria-label={label}
      value={name}
      placeholder={placeholder}
      maxLength={MAX_NAME_CHARS}
      onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => {
        if (done.current) return;
        done.current = true;
        onDone(cancelled.current ? null : name.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className={cn(
        "rounded-md border border-primary/60 bg-background px-2 py-1 text-sm text-foreground shadow-sm",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    />
  );
}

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
  // 隐藏图钉时固定方式已恢复为正常（见设置页“标题栏按钮”），这里不必再读后端。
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
      // 切换场景不渐变（2026-12-10 用户决定）。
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
