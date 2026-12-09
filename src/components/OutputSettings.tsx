import { Ellipsis, Eye, EyeOff, GripVertical, Pencil, Star, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  commands,
  type DeviceIcon,
  type FavoriteOutput,
  type OutputButtonStyle,
  type OutputKind,
  type OutputRow,
} from "@/bindings";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { BUTTON_STYLES, DEVICE_ICONS, FavoriteIcon, SelectionPill } from "@/components/OutputPicker";
import { OverflowText } from "@/components/OverflowText";
import {
  NotchSlider,
  type SelectOption,
  SettingRow,
  SettingsCard,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { formatLastSeen } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/audio";
import { MAX_FAVORITE_OUTPUTS, useSettingsStore } from "@/stores/settings";
import { useUndoStore } from "@/stores/undo";
import { fmt, t } from "@/lib/strings";

/** 与后端 `config::MAX_ALIAS_CHARS` 一致。 */
const MAX_NAME_CHARS = 40;
/** 与后端 `config::MAX_SEEN_OUTPUTS` 一致。 */
const MAX_SEEN_OUTPUTS = 30;

type Row = {
  id: string;
  /** 设备原名。 */
  name: string;
  kind: OutputKind | undefined;
  connected: boolean;
  /** 断开时，最近一次连接或断开的时间（自 1970 年起的毫秒数）；没有记录时为 `undefined`。 */
  lastSeen: number | undefined;
  favorite: FavoriteOutput | undefined;
  hidden: boolean;
  alias: string | undefined;
};

const OUTPUT_ROWS: SelectOption<OutputRow>[] = [
  { value: "name", label: t.settings.outputRows.name },
  { value: "favorites", label: t.settings.outputRows.favorites },
  { value: "hidden", label: t.settings.outputRows.hidden },
];

/**
 * 设置页“输出设备”：总音量卡片里显示设备名、常用设备按钮（快捷切换，下挂按钮样式、名称、图标）还是不显示，
 * 和设备列表。设备列表中每个设备一行，
 * 可设为常用、换图标、隐藏、重命名；常用设备排在前面，可拖动调整按钮顺序。
 * 断开的设备只要设置过（常用、隐藏、重命名）也列出。
 */
export function OutputSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  if (!settings) return null;

  const favorites = settings.favoriteOutputs;
  const outputRow = settings.outputRow;
  const showName = settings.outputButtonName;
  const showIcon = settings.outputButtonIcon;
  const showMore = settings.outputMoreButton;
  const style = settings.outputButtonStyle;
  // 紧凑图标只显示图标，名称和图标两项不起作用。
  const iconOnly = style === "compact" ? t.settings.iconOnly : undefined;

  return (
    <>
      <SettingsGroup>
        <SettingRow
          icon={Zap}
          title={t.settings.outputRow}
          description={t.settings.outputRowDescription}
          help={t.settings.outputRowHelp}
          isDefault={!defaults || outputRow === defaults.outputRow}
          onReset={() => defaults && save({ outputRow: defaults.outputRow })}
          // 选常用设备时自动展开、选别的时自动折叠。
          subOpen={outputRow === "favorites"}
          sub={
            <SubSettings>
              {favorites.length === 0 && (
                <p className="py-2 pr-3.5 pl-[2.875rem] text-xs text-muted-foreground">
                  {fmt(t.settings.noFavorites, { max: MAX_FAVORITE_OUTPUTS })}
                </p>
              )}
              <SettingRow
                title={t.settings.buttonStyle}
                isDefault={!defaults || style === defaults.outputButtonStyle}
                onReset={() => defaults && save({ outputButtonStyle: defaults.outputButtonStyle })}
              />
              <ButtonStylePicker
                value={style}
                showName={showName}
                showIcon={showIcon}
                showMore={showMore}
                onChange={(outputButtonStyle) => void save({ outputButtonStyle })}
              />
              <SettingRow
                title={t.settings.showName}
                disabled={iconOnly ?? (showName && !showIcon ? t.settings.nameOrIcon : undefined)}
              >
                <Switch
                  label={t.settings.showName}
                  checked={showName}
                  onChange={(outputButtonName) => void save({ outputButtonName })}
                />
              </SettingRow>
              <SettingRow
                title={t.settings.showIcon}
                disabled={iconOnly ?? (showIcon && !showName ? t.settings.nameOrIcon : undefined)}
              >
                <Switch
                  label={t.settings.showIcon}
                  checked={showIcon}
                  onChange={(outputButtonIcon) => void save({ outputButtonIcon })}
                />
              </SettingRow>
              <SettingRow
                title={t.settings.moreButton}
                help={t.settings.moreButtonHelp}
                isDefault={!defaults || showMore === defaults.outputMoreButton}
                onReset={() => defaults && save({ outputMoreButton: defaults.outputMoreButton })}
              >
                <Switch
                  label={t.settings.moreButton}
                  checked={showMore}
                  onChange={(outputMoreButton) => void save({ outputMoreButton })}
                />
              </SettingRow>
            </SubSettings>
          }
        >
          <NotchSlider
            label={t.settings.outputRow}
            value={outputRow}
            options={OUTPUT_ROWS}
            onChange={(outputRow) => void save({ outputRow })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup label={t.settings.groups.deviceList}>
        <SettingsCard>
          <DeviceList />
        </SettingsCard>
      </SettingsGroup>
    </>
  );
}

const STYLE_CHOICES: { value: OutputButtonStyle; label: string; hint: string }[] = [
  {
    value: "segmented",
    label: t.settings.buttonStyles.segmented,
    hint: t.settings.buttonStyles.segmentedHint,
  },
  {
    value: "light",
    label: t.settings.buttonStyles.light,
    hint: t.settings.buttonStyles.lightHint,
  },
  {
    value: "compact",
    label: t.settings.buttonStyles.compact,
    hint: t.settings.buttonStyles.compactHint,
  },
];

/** 还没有常用设备时，预览用的示例设备。 */
const SAMPLE_DEVICES: { name: string; icon: DeviceIcon }[] = [
  { name: t.deviceIcons.speaker, icon: "speaker" },
  { name: t.deviceIcons.headphones, icon: "headphones" },
  { name: t.deviceIcons.headset, icon: "headset" },
];

/**
 * 按钮样式：每种样式一个单选项，下面画出这种样式在主窗口中的样子（用常用设备，没有时用示例设备，
 * 第一个为当前设备）。预览用主窗口相同的样式（`BUTTON_STYLES`），并跟随“显示设备名”“显示图标”。
 */
function ButtonStylePicker({
  value,
  showName,
  showIcon,
  showMore,
  onChange,
}: {
  value: OutputButtonStyle;
  showName: boolean;
  showIcon: boolean;
  showMore: boolean;
  onChange: (style: OutputButtonStyle) => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const outputs = useAudioStore((s) => s.snapshot?.outputs) ?? [];
  const aliases = new Map(settings?.outputAliases.map((a) => [a.id, a.alias]));
  const favorites = settings?.favoriteOutputs ?? [];
  const devices =
    favorites.length > 0
      ? favorites.map((f) => ({
          name: aliases.get(f.id) ?? f.name,
          icon: f.icon,
          kind: outputs.find((o) => o.id === f.id)?.kind,
        }))
      : SAMPLE_DEVICES.map((d) => ({ ...d, kind: undefined }));

  const preview = (style: OutputButtonStyle) => {
    const look = BUTTON_STYLES[style];
    const compact = style === "compact";
    // 与主窗口相同：两项都关闭时仍显示名称，按钮不会是空的。
    const name = !compact && showName;
    const icon = compact || showIcon || !name;
    const buttons = (
      <span className={cn("group/pill", look.group)}>
        <SelectionPill className={look.pill} />
        {devices.map((d, i) => (
          <span
            key={`${d.name}-${i}`}
            data-on={i === 0 || undefined}
            className={cn(
              "relative flex items-center justify-center gap-1 text-xs",
              look.button,
              !compact && (name ? "min-w-0 flex-1 px-2" : "w-9 shrink-0"),
              i === 0 ? look.on : look.off,
            )}
          >
            {icon && <FavoriteIcon icon={d.icon} kind={d.kind} className={compact ? undefined : "size-3.5"} />}
            {name && <OverflowText title={null}>{d.name}</OverflowText>}
          </span>
        ))}
      </span>
    );
    // 与主窗口相同：“⋯”跟在按钮后面，紧凑样式也有。
    const more = showMore && (
      <span className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
        <Ellipsis size={16} aria-hidden />
      </span>
    );
    return compact ? (
      <span className="flex items-center justify-between gap-2">
        <OverflowText title={null} className="text-sm font-medium">{t.common.masterVolume}</OverflowText>
        <span className="flex items-center gap-1">
          {buttons}
          {more}
        </span>
      </span>
    ) : (
      <span className="flex items-center gap-1">
        {buttons}
        {more}
      </span>
    );
  };

  return (
    <div role="radiogroup" aria-label={t.settings.buttonStyle} className="flex flex-col gap-1.5 pb-3 pl-[2.875rem] pr-3.5">
      {STYLE_CHOICES.map((choice) => {
        const selected = value === choice.value;
        return (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(choice.value)}
            className={cn(
              "relative isolate flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              selected ? "border-primary/60 bg-primary/5" : "border-border hover:bg-accent/40",
            )}
          >
            <Ripple />
            <span className="flex items-start gap-2">
              {/* 单选圆点 */}
              <span
                aria-hidden
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2",
                  selected ? "border-primary" : "border-muted-foreground/60",
                )}
              >
                {selected && <span className="size-1.5 rounded-full bg-primary" />}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className={cn(selected && "font-medium")}>{choice.label}</span>
                <span className="text-xs text-muted-foreground">{choice.hint}</span>
              </span>
            </span>
            {/* 预览：和主窗口里总音量卡片中的样子相同。 */}
            <span aria-hidden className="pointer-events-none rounded-lg border border-border bg-card px-2.5 py-2">
              {preview(choice.value)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function DeviceList() {
  const settings = useSettingsStore((s) => s.settings);
  const outputs = useAudioStore((s) => s.snapshot?.outputs) ?? [];
  const setFavoriteOutput = useSettingsStore((s) => s.setFavoriteOutput);
  const setFavoriteIcon = useSettingsStore((s) => s.setFavoriteIcon);
  const reorderFavorites = useSettingsStore((s) => s.reorderFavorites);
  const setOutputHidden = useSettingsStore((s) => s.setOutputHidden);
  const renameOutput = useSettingsStore((s) => s.renameOutput);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [choosingIcon, setChoosingIcon] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clearHistory = async () => {
    const saved = useSettingsStore.getState().settings?.seenOutputs ?? [];
    const result = await commands.clearOutputHistory();
    setError(result.status === "error" ? result.error.message : null);
    if (result.status === "ok") {
      useUndoStore.getState().show(t.undo.outputHistoryCleared, async () => {
        const restored = await commands.restoreHistory([], saved);
        if (restored.status === "error") setError(restored.error.message);
      });
    }
  };
  const savedOrder = settings?.favoriteOutputs.map((f) => f.id) ?? [];
  const drag = useFavoriteDrag(savedOrder, (order) => void reorderFavorites(order));
  if (!settings) return null;

  const favorites = settings.favoriteOutputs;
  const quickSwitch = settings.outputRow === "favorites";
  const full = favorites.length >= MAX_FAVORITE_OUTPUTS;
  const row = (id: string, name: string): Row => {
    const output = outputs.find((o) => o.id === id);
    // 断开的设备用记录中的名称和类型（后端自动记录，见 src-tauri/src/app_history.rs）。
    const seen = settings.seenOutputs.find((o) => o.id === id);
    return {
      id,
      name: output?.name ?? seen?.name ?? name,
      kind: output?.kind ?? seen?.kind,
      connected: !!output,
      lastSeen: output ? undefined : seen?.lastSeen,
      favorite: favorites.find((f) => f.id === id),
      hidden: settings.hiddenOutputs.some((h) => h.id === id),
      alias: settings.outputAliases.find((a) => a.id === id)?.alias,
    };
  };
  const favoriteIds = drag.order ?? favorites.map((f) => f.id);
  const favoriteRows = favoriteIds.flatMap((id) => {
    const f = favorites.find((f) => f.id === id);
    return f ? [row(f.id, f.name)] : [];
  });
  const listed = new Set(favoriteIds);
  const otherRows: Row[] = [];
  // 已连接的 → 连接过的（最近断开的在前）→ 只隐藏或重命名过、没有记录的。
  for (const saved of [
    ...outputs,
    ...settings.seenOutputs,
    ...settings.hiddenOutputs,
    ...settings.outputAliases,
  ]) {
    if (listed.has(saved.id)) continue;
    listed.add(saved.id);
    otherRows.push(row(saved.id, saved.name));
  }

  const renderRow = (r: Row) => {
    const display = r.alias ?? r.name;
    const draggable = !!r.favorite && quickSwitch && renaming !== r.id && favorites.length > 1;
    const starHint = !quickSwitch
      ? t.settings.needQuickSwitch
      : r.favorite
        ? t.settings.unsetFavorite
        : full
          ? fmt(t.settings.favoritesFull, { max: MAX_FAVORITE_OUTPUTS })
          : t.settings.setFavorite;
    const starDisabled = !quickSwitch || (!r.favorite && full);
    return (
      <li
        key={r.id}
        // ↑ / ↓ 在设置项之间移动焦点（见 src/lib/keyboard-nav.ts）。
        data-nav="setting"
        data-favorite={r.favorite ? r.id : undefined}
        className={cn("rounded-md", drag.dragging === r.id && "bg-accent/60 opacity-70")}
      >
        <div className="flex min-h-8 items-center gap-1">
          {/* 常用设备左侧为拖动手柄，其余设备留出相同宽度，图标对齐。 */}
          <span
            aria-hidden
            onPointerDown={draggable ? (e) => drag.start(r.id, e) : undefined}
            className={cn(
              "flex h-7 w-3 shrink-0 touch-none items-center justify-center text-muted-foreground/60",
              draggable ? "cursor-grab active:cursor-grabbing" : "invisible",
            )}
          >
            <GripVertical size={12} />
          </span>
          {r.favorite ? (
            <IconButton
              label={fmt(t.settings.changeIcon, { name: display })}
              aria-expanded={choosingIcon === r.id}
              onClick={() => setChoosingIcon(choosingIcon === r.id ? null : r.id)}
              className="size-7"
            >
              <FavoriteIcon icon={r.favorite.icon} kind={r.kind} />
            </IconButton>
          ) : (
            <span className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
              <FavoriteIcon icon={null} kind={r.kind} />
            </span>
          )}
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {renaming === r.id ? (
              <RenameInput
                initial={display}
                placeholder={r.name}
                onDone={(name) => {
                  setRenaming(null);
                  if (name !== null) void renameOutput({ id: r.id, name: r.name }, name || null);
                }}
              />
            ) : (
              <OverflowText
                title={r.alias ? fmt(t.settings.renamedApp, { alias: r.alias, name: r.name }) : r.name}
                onlyWhenTruncated={!r.alias}
                className={cn((r.hidden || !r.connected) && "text-muted-foreground")}
              >
                {display}
              </OverflowText>
            )}
            {!r.connected && renaming !== r.id && (
              <span className="shrink-0 text-11 text-muted-foreground">
                {r.lastSeen === undefined
                  ? t.common.notConnected
                  : fmt(t.common.lastConnected, { time: formatLastSeen(r.lastSeen) })}
              </span>
            )}
          </span>
          <Tooltip content={starHint}>
            <button
              type="button"
              aria-pressed={!!r.favorite}
              aria-disabled={starDisabled && !r.favorite}
              aria-label={starHint}
              onClick={() => {
                if (!quickSwitch || (!r.favorite && full)) return;
                void setFavoriteOutput({ id: r.id, name: r.name }, !r.favorite);
                if (r.favorite && choosingIcon === r.id) setChoosingIcon(null);
              }}
              className={cn(
                "relative isolate inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                r.favorite && quickSwitch ? "text-primary" : "text-muted-foreground/60",
                starDisabled ? "cursor-default opacity-50" : "hover:bg-accent",
              )}
            >
              <Ripple disabled={starDisabled && !r.favorite} />
              <Star size={15} fill={r.favorite ? "currentColor" : "none"} />
            </button>
          </Tooltip>
          <IconButton
            label={fmt(r.hidden ? t.settings.showInList : t.settings.hideInList, { name: display })}
            aria-pressed={r.hidden}
            onClick={() => void setOutputHidden({ id: r.id, name: r.name }, !r.hidden)}
            className={cn("size-7", r.hidden && "text-muted-foreground/60")}
          >
            {r.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </IconButton>
          <IconButton
            label={fmt(t.settings.renameItem, { name: display })}
            onClick={() => setRenaming(r.id)}
            className="size-7"
          >
            <Pencil size={14} />
          </IconButton>
        </div>
        {r.favorite && (
          <Expand open={choosingIcon === r.id} fitWindow>
            <IconChoices
              value={r.favorite.icon}
              kind={r.kind}
              onChange={(icon) => void setFavoriteIcon(r.id, icon)}
            />
          </Expand>
        )}
      </li>
    );
  };

  return (
    // min-w-0：设备名过长时在行内截断，不把整个设置页撑宽。
    <div className="min-w-0">
      <p className="pb-1 text-xs text-muted-foreground">{t.settings.editIconHint}</p>
      <ul aria-label={t.settings.favoriteDevices} className="flex flex-col">
        {favoriteRows.map(renderRow)}
      </ul>
      {favoriteRows.length > 0 && otherRows.length > 0 && (
        <div aria-hidden className="my-1 border-t border-border/70" />
      )}
      <ul aria-label={t.settings.otherDevices} className="flex flex-col">
        {otherRows.map(renderRow)}
      </ul>
      <div className="mt-1 flex items-start justify-between gap-3 border-t border-border/70 pt-1.5">
        <p className="text-xs text-muted-foreground">
          {fmt(t.settings.deviceHistoryFootnote, { max: MAX_SEEN_OUTPUTS })}
        </p>
        {settings.seenOutputs.some((o) => !outputs.some((c) => c.id === o.id)) && (
          <button
            type="button"
            onClick={() => void clearHistory()}
            className="relative isolate shrink-0 rounded-md px-1.5 py-0.5 text-xs text-primary hover:bg-accent"
          >
            <Ripple />
            {t.common.clearHistory}
          </button>
        )}
      </div>
      {error && <p className="pt-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}

/**
 * 常用设备拖动排序：从手柄按下后移动，经过其他常用设备（`data-favorite`）时换位，松手保存。
 * 不用 HTML5 拖放：Tauri 在 Windows 上默认接管窗口的拖放（用于拖入文件），网页收不到 dragover / drop。
 * 主界面的应用拖动（`use-app-drag.ts`）也是这样做的。按 Esc 或窗口失焦时取消。
 */
function useFavoriteDrag(saved: string[], onCommit: (order: string[]) => void) {
  const [state, setState] = useState<{ id: string; order: string[] } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const savedKey = saved.join("\n");

  useEffect(() => {
    if (!state) return;
    const move = (e: PointerEvent) => {
      const current = stateRef.current;
      if (!current) return;
      // 松手事件丢失（在窗口外松开）：移回时已没有按键按下。
      if (e.buttons === 0) return setState(null);
      const over = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>("[data-favorite]")?.dataset.favorite;
      if (!over || over === current.id) return;
      const order = current.order.filter((id) => id !== current.id);
      order.splice(current.order.indexOf(over), 0, current.id);
      setState({ ...current, order });
    };
    const end = () => {
      const current = stateRef.current;
      setState(null);
      if (current && current.order.join("\n") !== savedKey) onCommitRef.current(current.order);
    };
    const cancel = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      // Esc 只取消拖动，不关闭设置窗口（见 SettingsPage）。
      e.preventDefault();
      setState(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", cancel, true);
    };
  }, [state !== null, savedKey]);

  return {
    /** 拖动中的顺序；没在拖动时为 `null`。 */
    order: state?.order ?? null,
    dragging: state?.id ?? null,
    start: (id: string, e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      setState({ id, order: saved });
    },
  };
}

/** 常用设备的图标：第一个为“按设备类型”。 */
function IconChoices({
  value,
  kind,
  onChange,
}: {
  value: DeviceIcon | null;
  kind: OutputKind | undefined;
  onChange: (icon: DeviceIcon | null) => void;
}) {
  const choices: { value: DeviceIcon | null; label: string }[] = [
    { value: null, label: t.deviceIcons.byKind },
    ...DEVICE_ICONS,
  ];
  return (
    <div role="radiogroup" aria-label={t.settings.buttonIcon} className="flex flex-wrap gap-1 py-1 pl-11">
      {choices.map((choice) => (
        <Tooltip key={choice.label} content={choice.label}>
          <button
            type="button"
            role="radio"
            aria-checked={value === choice.value}
            aria-label={choice.label}
            onClick={() => onChange(choice.value)}
            className={cn(
              "relative isolate inline-flex size-7 items-center justify-center rounded-md border transition-colors",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              value === choice.value
                ? "border-primary/50 bg-primary/12 text-primary"
                : "border-border text-muted-foreground hover:bg-accent",
            )}
          >
            <Ripple />
            <FavoriteIcon icon={choice.value} kind={kind} />
            {choice.value === null && (
              <span className="absolute right-0.5 bottom-0 text-[8px] font-semibold">A</span>
            )}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

/** 行内重命名：回车或失焦完成，Esc 取消；完成时交出去掉首尾空白的名称，取消时为 `null`。 */
export function RenameInput({
  initial,
  placeholder,
  onDone,
  label = t.common.deviceName,
}: {
  initial: string;
  placeholder: string;
  onDone: (name: string | null) => void;
  /** 无障碍标签，默认为“设备名称”。 */
  label?: string;
}) {
  const [name, setName] = useState(initial);
  const cancelled = useRef(false);
  return (
    <input
      autoFocus
      aria-label={label}
      value={name}
      placeholder={placeholder}
      maxLength={MAX_NAME_CHARS}
      onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => onDone(cancelled.current ? null : name.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className={cn(
        "h-7 min-w-0 flex-1 rounded-md border border-primary/60 bg-background px-2 text-sm text-foreground",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    />
  );
}
