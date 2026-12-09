import {
  ArrowRight,
  BookmarkPlus,
  ChevronDown,
  FolderPlus,
  Headphones,
  Music,
  Pin,
  Play,
  Settings as SettingsIcon,
  Speaker,
  Volume2,
} from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import type {
  OutputRow,
  PopupDirection,
  PopupSpeed,
  PopupStyle,
  Settings,
  Settings_Serialize,
} from "@/bindings";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { PlayingIcon } from "@/components/PlayingIcon";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";

/**
 * 设置页里主面板各部分的示例：点示例上的部位来显示或隐藏它，改设置不用先想象效果。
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

/** 主面板标题栏的示例：点软件名、各按钮来显示或隐藏。 */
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
 * 气泡（见 MainPage 的 `MasterCard`），这里画成不能点的虚线框。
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
  /** 选了常用设备但还没有常用设备时，主面板仍显示设备名，提示里说明。 */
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

/** 与后端 `animation.rs` 一致的时长（毫秒）和曲线，按速度档乘 `SPEED_FACTOR`。 */
const ENTER_MS = 50;
const ENTER_FROM_EDGE_MS = 160;
const EXIT_MS = 100;
const ENTER_EASING = "cubic-bezier(0.33, 1, 0.68, 1)";
const EXIT_EASING = "cubic-bezier(0.32, 0, 0.67, 0)";
const SPEED_FACTOR: Record<PopupSpeed, number> = { fast: 0.5, normal: 1, slow: 2 };
/** 与后端 `window::slide_distance` 一致：轻微滑入的距离，按示例面板与真实窗口的宽度比例缩小。 */
const SLIDE_DISTANCE = 24;

/**
 * 弹出动画预览：一块示意屏幕，底边是任务栏（“自动”按任务栏在底部演示），右下角的小面板按当前的方向、
 * 样式、速度先滑出再滑入，时长、曲线、距离都与真实动画一致。改这几项或点“播放”时播放一次。
 */
export function PopupPreview({
  direction,
  style,
  speed,
  windowWidth,
}: {
  direction: PopupDirection;
  style: PopupStyle;
  speed: PopupSpeed;
  windowWidth: number;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const running = useRef<Animation[]>([]);

  const play = async () => {
    const box = screen.current?.getBoundingClientRect();
    const el = panel.current;
    if (!box || !el) return;
    for (const a of running.current) a.cancel();
    running.current = [];
    if (style === "none" || reducedMotion()) return;
    const rect = el.getBoundingClientRect();
    const edge = direction === "auto" ? "fromBottom" : direction;
    // 滑出屏幕：整个面板移到示意屏幕那一边的外面。
    const offscreen = {
      fromBottom: `translateY(${box.bottom - rect.top}px)`,
      fromTop: `translateY(${box.top - rect.bottom}px)`,
      fromLeft: `translateX(${box.left - rect.right}px)`,
      fromRight: `translateX(${box.right - rect.left}px)`,
    }[edge];
    const d = (SLIDE_DISTANCE * rect.width) / windowWidth;
    const near = {
      fromBottom: `translateY(${d}px)`,
      fromTop: `translateY(${-d}px)`,
      fromLeft: `translateX(${-d}px)`,
      fromRight: `translateX(${d}px)`,
    }[edge];
    const factor = SPEED_FACTOR[speed];
    const exit = el.animate([{ transform: "none" }, { transform: offscreen }], {
      duration: EXIT_MS * factor,
      easing: EXIT_EASING,
      fill: "forwards",
    });
    running.current = [exit];
    try {
      await exit.finished;
      // 停一下再滑入，看清楚是从哪里进来的。
      await new Promise((r) => setTimeout(r, 400));
      if (running.current[0] !== exit) return;
      const enter = el.animate([{ transform: style === "slide" ? near : offscreen }, { transform: "none" }], {
        duration: (style === "slide" ? ENTER_MS : ENTER_FROM_EDGE_MS) * factor,
        easing: ENTER_EASING,
      });
      exit.cancel();
      running.current = [enter];
    } catch {
      // 被下一次播放取消。
    }
  };

  // 改了方向、样式、速度就播放一次（打开页面时不播放）。
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void play();
  }, [direction, style, speed]);

  return (
    <div className="flex items-end gap-2">
      <div
        ref={screen}
        aria-hidden
        className="relative h-36 flex-1 overflow-hidden rounded-lg border border-border bg-muted/40"
      >
        <div
          ref={panel}
          className="absolute right-3 bottom-6 flex w-20 flex-col gap-1.5 rounded-md border border-border bg-card p-2 shadow-sm"
        >
          <span className="h-1.5 w-10 rounded-full bg-muted-foreground/30" />
          <span className="h-1.5 w-full rounded-full bg-primary/60" />
          <span className="h-1.5 w-full rounded-full bg-primary/60" />
          <span className="h-1.5 w-3/4 rounded-full bg-primary/60" />
        </div>
        <div className="absolute inset-x-0 bottom-0 h-4 border-t border-border bg-card" />
      </div>
      <IconButton label={t.settings.popupPreviewPlay} onClick={() => void play()} className="size-8">
        <Play size={16} />
      </IconButton>
    </div>
  );
}
