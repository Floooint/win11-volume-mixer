import { ChevronDown, Ellipsis, Phone } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type Ref, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type AudioSnapshot,
  commands,
  type FavoriteOutput,
  type OutputAlias,
  type OutputButtonStyle,
  type OutputDevice,
  type SavedOutput,
} from "@/bindings";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import {
  BUTTON_STYLES,
  FavoriteIcon,
  favoriteButtonParts,
  OutputPicker,
  SelectionPill,
} from "@/components/OutputPicker";
import { OverflowText } from "@/components/OverflowText";
import { BoostBar } from "@/components/BoostBar";
import { VolumeRow } from "@/components/VolumeRow";
import { menuData } from "@/lib/context-menu";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/audio";
import { AMP_BOOST_MIN, ampBoostMax, useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";
import { RenameField } from "@/components/RenameField";

const NO_OUTPUTS: SavedOutput[] = [];
const NO_OUTPUT_ALIASES: OutputAlias[] = [];
const NO_FAVORITES: FavoriteOutput[] = [];

/**
 * 系统音量。点击这一块（滑块、静音按钮、音量数字除外）弹出输出设备列表，切换后收起；
 * 列表中不显示设置里隐藏的设备（正在播放或通话的设备除外）。没有可切换的设备时不弹出。
 *
 * 列表是浮在卡片上方（置顶时在下方）的浮层，不改变窗口高度：展开时若让窗口跟着变高，
 * 窗口每帧都要重排 WebView，动画会卡顿，内容区还会短暂露出空白。
 * 点击列表外、按 Esc 或窗口失焦时收起。
 *
 * 用 `memo`：调应用音量、拖动应用时主窗口每次都重新渲染，总音量的数据没变就跳过。
 */
export const MasterSection = memo(function MasterSection({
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
  // 常用设备选过的图标。不显示常用设备时也用在设备名前和设备列表中，与重命名一样处处生效。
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
        // 点在滑块、按钮、输入框上时不弹出。显示常用设备时由“⋯”按钮打开列表（“⋯”可隐藏）。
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
          // 键盘：滑块上按 Enter 打开设备列表；显示常用设备时进入这一行，在设备按钮之间移动（见 src/lib/keyboard-nav.ts）。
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
 * 常用输出设备按钮（设置“显示输出设备”选“常用设备”时代替设备名）：每个常用设备一个按钮，点击同时用于播放和通话，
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
  /** 有其他设备可选，“⋯”可用。 */
  canPick: boolean;
  open: boolean;
  triggerRef: Ref<HTMLButtonElement>;
  onToggleList: () => void;
  onSelect: (deviceId: string) => void;
}) {
  const currentIsFavorite = favorites.some((f) => outputs.find((o) => o.id === f.id)?.isDefault);
  const compact = buttonStyle === "compact";
  const look = BUTTON_STYLES[buttonStyle];
  const nameSetting = useSettingsStore((s) => s.settings?.outputButtonName ?? true);
  const iconSetting = useSettingsStore((s) => s.settings?.outputButtonIcon ?? true);
  const parts = favoriteButtonParts(buttonStyle, nameSetting, iconSetting);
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
                parts.width,
                current ? look.on : look.off,
                !output && "cursor-default opacity-40 hover:bg-transparent hover:text-muted-foreground",
              )}
            >
              <Ripple />
              {parts.icon && (
                <FavoriteIcon
                  icon={favorite.icon}
                  kind={output?.kind}
                  className={compact ? undefined : "size-3.5"}
                />
              )}
              {parts.name && <OverflowText title={null}>{name}</OverflowText>}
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
