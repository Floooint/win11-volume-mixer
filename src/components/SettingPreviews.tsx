import {
  ArrowRight,
  BookmarkPlus,
  ChevronDown,
  FolderPlus,
  Headphones,
  Music,
  Pin,
  Settings as SettingsIcon,
  Speaker,
  Volume2,
} from "lucide-react";
import type { ReactNode } from "react";
import type { OutputRow, Settings, Settings_Serialize, SliderStyle } from "@/bindings";
import { OverflowText } from "@/components/OverflowText";
import { PlayingIcon } from "@/components/PlayingIcon";
import { Ripple } from "@/components/Ripple";
import { PILL_THUMB_LOOK } from "@/components/SettingControls";
import { Tooltip } from "@/components/Tooltip";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";

/**
 * 设置页里主窗口各部分的示例：点示例上的部位来显示或隐藏它，改设置不用先想象效果。
 * 隐藏的部位仍留在原处，画成虚线框、变浅，方便再点回来。
 */

/** 示例的外框。 */
const FRAME = "rounded-lg border border-border bg-background/60 px-3 py-2.5";

/** 示例里的音量条，只是示意，不能拖。 */
function SampleSlider({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("flex w-full items-center gap-2 text-muted-foreground", className)}>
      <Volume2 size={14} className="shrink-0" />
      <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full w-3/5 rounded-full bg-primary/70" />
      </span>
    </span>
  );
}

/**
 * 示例上可以点的一个部位。`on` 为显示中；`blocked` 为不能点的原因（依赖的部位没显示），置灰，
 * 用 `aria-disabled` 而不是 `disabled`，悬停时仍能看到原因。`toggle` 为 `false` 时不是开关（如点了跳到别的页）。
 */
function PreviewPart({
  on,
  label,
  tip,
  blocked,
  toggle = true,
  onClick,
  className,
  children,
}: {
  on: boolean;
  /** 读屏文字。 */
  label: string;
  tip: string;
  blocked?: string;
  toggle?: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip content={blocked ?? tip}>
      <button
        type="button"
        aria-pressed={toggle ? on : undefined}
        aria-disabled={blocked ? true : undefined}
        aria-label={label}
        onClick={blocked ? undefined : onClick}
        className={cn(
          "relative isolate flex max-w-full items-center rounded-sm border transition-colors",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          blocked
            ? "cursor-not-allowed border-dashed border-border opacity-35"
            : on
              ? "border-transparent hover:border-primary/50 hover:bg-primary/8"
              : "border-dashed border-muted-foreground/40 opacity-45 hover:bg-accent hover:opacity-70",
          className,
        )}
      >
        {!blocked && <Ripple />}
        {children}
      </button>
    </Tooltip>
  );
}

/** 开关类部位的提示：第一行“显示 / 隐藏××”，第二行说明。 */
const toggleTip = (on: boolean, label: string, hint?: string) =>
  fmt(on ? t.settings.appCardHide : t.settings.appCardShow, { label }) + (hint ? `\n${hint}` : "");

type TitleBarPatch = Partial<
  Pick<Settings, "showTitle" | "showSceneButton" | "showGroupButton" | "showPinButton" | "showSettingsButton">
>;

/** 主窗口标题栏的示例：点软件名、各按钮来显示或隐藏。 */
export function TitleBarPreview({
  s,
  onChange,
}: {
  s: Pick<Settings_Serialize, keyof TitleBarPatch>;
  onChange: (patch: TitleBarPatch) => void;
}) {
  const buttons = [
    {
      key: "showSceneButton",
      label: t.common.saveScene,
      hint: t.settings.saveSceneHint,
      icon: <BookmarkPlus size={16} />,
    },
    {
      key: "showGroupButton",
      label: t.common.newGroup,
      hint: t.settings.newGroupHint,
      icon: <FolderPlus size={16} />,
    },
    { key: "showPinButton", label: t.common.pinWindow, hint: t.settings.pinWindowHint, icon: <Pin size={16} /> },
    {
      key: "showSettingsButton",
      label: t.common.settings,
      hint: t.settings.settingsButtonHint,
      icon: <SettingsIcon size={16} />,
    },
  ] as const;
  return (
    <div className={cn(FRAME, "flex items-center justify-between gap-2")}>
      <PreviewPart
        on={s.showTitle}
        label={fmt(t.settings.appCardShow, { label: t.settings.titleBarParts.title })}
        tip={toggleTip(s.showTitle, t.settings.titleBarParts.title)}
        onClick={() => onChange({ showTitle: !s.showTitle })}
        className="min-w-0 px-1"
      >
        <OverflowText className="text-sm font-semibold">{t.common.appName}</OverflowText>
      </PreviewPart>
      <span className="flex shrink-0 items-center gap-1">
        {buttons.map((b) => (
          <PreviewPart
            key={b.key}
            on={s[b.key]}
            label={fmt(t.settings.titleButtonShow, { label: b.label })}
            tip={`${fmt(s[b.key] ? t.settings.titleButtonHide : t.settings.titleButtonShow, { label: b.label })}\n${b.hint}`}
            onClick={() => onChange({ [b.key]: !s[b.key] })}
            className="size-8 justify-center text-muted-foreground"
          >
            {b.icon}
          </PreviewPart>
        ))}
      </span>
    </div>
  );
}

/** 点设备行时按这个顺序轮流切换。 */
const NEXT_OUTPUT_ROW: Record<OutputRow, OutputRow> = { name: "favorites", favorites: "hidden", hidden: "name" };

/**
 * 总音量卡片的示例：点“总音量”标题显示或隐藏；点设备行在设备名、常用设备、不显示之间轮流切换，
 * 右侧的链接跳到输出设备页（选常用设备、按钮样式在那里）。标题和设备行都不显示时，数字改为拖动时的
 * 气泡（见 MainPage 的 `MasterSection`），这里画成不能点的虚线框。
 */
export function MasterCardPreview({
  showTitle,
  outputRow,
  hasFavorites,
  onChange,
  onOpenOutputs,
}: {
  showTitle: boolean;
  outputRow: OutputRow;
  /** 选了常用设备但还没有常用设备时，主窗口仍显示设备名，提示里说明。 */
  hasFavorites: boolean;
  onChange: (patch: Partial<Pick<Settings, "showMasterTitle" | "outputRow">>) => void;
  onOpenOutputs: () => void;
}) {
  const rowHidden = outputRow === "hidden";
  const next = NEXT_OUTPUT_ROW[outputRow];
  const rowTip = fmt(t.settings.masterCardDeviceTip, {
    mode: t.settings.outputRows[outputRow],
    next: t.settings.outputRows[next],
  });
  const device =
    outputRow === "favorites" ? (
      <span className="flex items-center gap-1 text-xs">
        <span className="flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 font-semibold text-primary">
          <Speaker size={12} />
          {t.settings.masterCardSampleDevice}
        </span>
        <span className="flex items-center gap-1 px-2 py-0.5 text-muted-foreground">
          <Headphones size={12} />
          {t.settings.appCardSampleDevice}
        </span>
      </span>
    ) : (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Speaker size={13} />
        {t.settings.masterCardSampleDevice}
        <ChevronDown size={13} />
      </span>
    );
  const value = <span className="px-1 text-xs tabular-nums text-muted-foreground">54%</span>;
  return (
    <div className={cn(FRAME, "flex flex-col items-start gap-0.5")}>
      <span className="flex w-full items-center justify-between gap-2">
        <PreviewPart
          on={showTitle}
          label={fmt(t.settings.appCardShow, { label: t.settings.masterCardParts.title })}
          tip={toggleTip(showTitle, t.settings.masterCardParts.title, t.settings.showMasterTitleHelp)}
          onClick={() => onChange({ showMasterTitle: !showTitle })}
          className="px-1"
        >
          <span className="text-sm font-medium">{t.common.masterVolume}</span>
        </PreviewPart>
        {!showTitle && rowHidden ? (
          <Tooltip content={t.settings.masterCardValueHidden}>
            <span className="rounded-sm border border-dashed border-border opacity-35">{value}</span>
          </Tooltip>
        ) : (
          value
        )}
      </span>
      <span className="flex w-full items-center justify-between gap-2">
        <PreviewPart
          on={!rowHidden}
          toggle={false}
          label={rowTip}
          tip={outputRow === "favorites" && !hasFavorites ? `${rowTip}\n${t.settings.masterCardNoFavorites}` : rowTip}
          onClick={() => onChange({ outputRow: next })}
          className="px-1 py-0.5"
        >
          {device}
        </PreviewPart>
        <button
          type="button"
          onClick={onOpenOutputs}
          className={cn(
            "relative isolate inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-xs text-primary",
            "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          )}
        >
          <Ripple />
          {t.settings.masterCardOpenOutputs}
          <ArrowRight size={11} aria-hidden className="shrink-0" />
        </button>
      </span>
      <SampleSlider className="mt-1" />
    </div>
  );
}

type AppCardPatch = Partial<Pick<Settings, "showAppNames" | "showPlayingIcon" | "showAppInfo">>;

/**
 * 应用卡片的示例：点名称、播放图标、补充信息来显示或隐藏。不显示名称时另外两项也不显示
 * （见 `VolumeRow` 的 `hideName`），置灰不能点。
 */
export function AppCardPreview({
  name,
  playing,
  info,
  onChange,
}: {
  name: boolean;
  playing: boolean;
  info: boolean;
  onChange: (patch: AppCardPatch) => void;
}) {
  const needsName = name ? undefined : t.settings.appCardNeedsName;
  const sampleInfo = `${fmt(t.common.outputTo, { name: t.settings.appCardSampleDevice })} · ${fmt(t.common.soundCount, { count: 2 })}`;
  return (
    <div className={cn(FRAME, "flex items-center gap-3")}>
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary"
      >
        <Music size={18} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex items-center gap-1.5">
          <PreviewPart
            on={playing}
            label={fmt(t.settings.appCardShow, { label: t.settings.appCardParts.playing })}
            tip={toggleTip(playing, t.settings.appCardParts.playing, t.settings.showPlayingIconHelp)}
            blocked={needsName}
            onClick={() => onChange({ showPlayingIcon: !playing })}
            className="-mx-1 px-1"
          >
            <PlayingIcon size={14} className="text-primary" />
          </PreviewPart>
          <PreviewPart
            on={name}
            label={fmt(t.settings.appCardShow, { label: t.settings.appCardParts.name })}
            tip={toggleTip(name, t.settings.appCardParts.name, t.settings.showAppNamesHelp)}
            onClick={() => onChange({ showAppNames: !name })}
            className="-mx-1 px-1"
          >
            <span className="text-sm font-semibold">{t.settings.appCardSample}</span>
          </PreviewPart>
        </span>
        <PreviewPart
          on={info}
          label={fmt(t.settings.appCardShow, { label: t.settings.appCardParts.info })}
          tip={toggleTip(info, t.settings.appCardParts.info, t.settings.showAppInfoHelp)}
          blocked={needsName}
          onClick={() => onChange({ showAppInfo: !info })}
          className="-mx-1 px-1"
        >
          <OverflowText className="text-xs text-muted-foreground">{sampleInfo}</OverflowText>
        </PreviewPart>
        <SampleSlider className="mt-1" />
      </div>
    </div>
  );
}

const SLIDER_STYLE_CHOICES: { value: SliderStyle; label: string }[] = [
  { value: "classic", label: t.settings.sliderStyles.classic },
  { value: "capsule", label: t.settings.sliderStyles.capsule },
];

/**
 * 音量条样式的示例：经典、胶囊各画一条主窗口里的音量条（标准粗细，60%），点哪条选哪种。
 * 画法同 VolumeSlider；设置窗口没有主窗口的 data-slider / data-track，所以尺寸按标准档写死在这里，
 * 改 src/index.css 中的标准档时同步。
 */
export function SliderStylePreview({
  value,
  followCorners,
  onChange,
}: {
  value: SliderStyle;
  followCorners: boolean;
  onChange: (style: SliderStyle) => void;
}) {
  const round = followCorners ? "rounded-pill" : "rounded-full";
  const sample = (style: SliderStyle) =>
    style === "classic" ? (
      // 轨道 4px、拖柄 16px，同 VolumeSlider 的经典样式。
      <span className="relative mx-[3px] flex h-4 items-center">
        <span className="relative h-1 w-full overflow-hidden rounded-full bg-muted-foreground/25">
          <span className="absolute inset-y-0 left-0 w-3/5 rounded-full bg-primary" />
        </span>
        <span className="absolute top-0 left-[calc(60%-8px)] size-4 rounded-full border-4 border-primary bg-background shadow-sm" />
      </span>
    ) : (
      // 轨道 16px、拖柄 24.4px、缩进 3.2px，同 src/index.css 的胶囊标准档。
      <span className={cn("relative block h-4 overflow-hidden bg-(--slider-rail)", round)}>
        <span className={cn("absolute inset-y-0 left-0 w-[calc(60%+12.2px)] bg-(--slider-fill)", round)} />
        <span className="absolute inset-y-0 left-[calc(60%-12.2px)] w-[24.4px]">
          <span className={cn("absolute inset-[3.2px]", round, PILL_THUMB_LOOK)} />
        </span>
      </span>
    );
  return (
    <div role="radiogroup" aria-label={t.settings.sliderStyle} className="grid grid-cols-2 gap-2">
      {SLIDER_STYLE_CHOICES.map((choice) => {
        const selected = value === choice.value;
        return (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(choice.value)}
            className={cn(
              "relative isolate flex flex-col gap-2.5 rounded-lg border px-3 pt-2 pb-3 text-left motion-safe:transition-colors",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              selected ? "border-primary bg-primary/10" : "border-border hover:bg-accent",
            )}
          >
            <Ripple />
            <span className={cn("text-sm", selected && "font-medium")}>{choice.label}</span>
            <span aria-hidden className="pointer-events-none flex items-center gap-2 text-muted-foreground">
              <Volume2 size={14} className="shrink-0" />
              <span className="min-w-0 flex-1">{sample(choice.value)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
