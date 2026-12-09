import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpFromLine,
  ALargeSmall,
  Bell,
  Clapperboard,
  BookmarkPlus,
  ChevronsUp,
  CircleOff,
  Contrast,
  Cpu,
  Ellipsis,
  ExternalLink,
  FoldVertical,
  FolderPlus,
  GitCommitHorizontal,
  Hash,
  Hand,
  Heading,
  History,
  Hourglass,
  Headphones,
  Info,
  Keyboard,
  LayoutGrid,
  LetterText,
  Leaf,
  type LucideIcon,
  MemoryStick,
  Monitor,
  Moon,
  Mouse,
  Move,
  MoveVertical,
  MoveHorizontal,
  Music,
  Paintbrush,
  PanelBottom,
  PanelTop,
  Palette,
  Pin,
  Power,
  RefreshCw,
  RotateCcw,
  Rows3,
  Settings as SettingsIcon,
  Shapes,
  ShieldCheck,
  SlidersHorizontal,
  SlidersVertical,
  SquareRoundCorner,
  Sparkles,
  Speaker,
  Sun,
  SunMoon,
  Tag,
  Type,
  UnfoldVertical,
  Volume2,
  WandSparkles,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type CornerStyle,
  type Density,
  type SliderStyle,
  type TrackThickness,
  type FontMode,
  type MotionLevel,
  type PopupDirection,
  type PopupSpeed,
  type PanelDrag,
  type PopupStyle,
  type SavedApp,
  type Settings_Serialize as Settings,
  type SystemSettingsPage,
  type TextOverflow,
  type ThemeMode,
  type TrayStyle,
  type WindowPolicy_Serialize as WindowPolicy,
  type VirtualAudio,
} from "@/bindings";
import { AboutPage } from "@/components/AboutPage";
import { useUpdateStatus } from "@/lib/update";
import { focusFirstCard, isEntered, isTextInput, returnToCard } from "@/lib/keyboard-nav";
import { AmpSettings } from "@/components/AmpSettings";
import { AppsSettings } from "@/components/AppsSettings";
import { ColorPicker, CustomSwatch } from "@/components/ColorPicker";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { PlayingIcon } from "@/components/PlayingIcon";
import { OutputSettings } from "@/components/OutputSettings";
import { UndoToast } from "@/components/UndoToast";
import { RichText } from "@/components/RichText";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Ripple } from "@/components/Ripple";
import { ShortcutSettings, WheelModifierSettings } from "@/components/ShortcutSettings";
import { Tooltip } from "@/components/Tooltip";
import {
  NotchSlider,
  NumberInput,
  type PresetOption,
  PresetSlider,
  Select,
  type SelectOption,
  SettingRow,
  SettingsCard,
  SettingsGroup,
  Slider,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { ACCENT_PRESETS, isCustomAccent, useSystemAccent } from "@/lib/accent";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";
import { reducedMotion } from "@/lib/motion";

/** `name`：标题下方说明里用的短名，不带“（推荐）”，免得“）：”连在一起挤成两行。 */
const MODES: (SelectOption<WindowPolicy> & { hint: string; name?: string })[] = [
  {
    value: "smart",
    label: t.settings.modes.smart,
    name: t.settings.modes.smartName,
    hint: t.settings.modes.smartHint,
    icon: Sparkles,
  },
  { value: "resident", label: t.settings.modes.resident, hint: t.settings.modes.residentHint, icon: Zap },
  { value: "silent", label: t.settings.modes.silent, hint: t.settings.modes.silentHint, icon: Leaf },
];

/** 运行模式的说明，直接显示在标题下方：每种模式一行，当前模式加深。 */
function ModesDescription({ current }: { current: WindowPolicy }) {
  return (
    <>
      {MODES.map((mode) => (
        <span
          key={mode.value}
          className={cn("block", mode.value === current && "text-foreground")}
        >
          <span className="font-medium">{mode.name ?? mode.label}</span>：<RichText text={mode.hint} />
        </span>
      ))}
    </>
  );
}

const FONTS: SelectOption<FontMode>[] = [
  { value: "bundled", label: t.settings.fonts.bundled },
  { value: "system", label: t.settings.fonts.system },
];

export const THEMES: SelectOption<ThemeMode>[] = [
  { value: "system", label: t.common.followSystem, icon: Contrast },
  { value: "light", label: t.settings.themes.light, icon: Sun },
  { value: "dark", label: t.settings.themes.dark, icon: Moon },
];

/**
 * 强调色设置行：右侧为色环（预设色、“跟随系统”、自定义颜色），自定义取色器展开在下方。
 * 预设色按深浅主题调整亮度；自定义颜色原样使用（见 src/lib/accent.ts）。
 */
export function AccentSetting({
  value,
  onChange,
  onPreview,
  isDefault,
  onReset,
}: {
  value: string | null;
  isDefault?: boolean;
  onReset?: () => void;
  onChange: (accent: string | null) => void;
  /** 拖动取色器时预览，不保存。 */
  onPreview: (accent: string) => void;
}) {
  const system = useSystemAccent();
  const systemColor = system?.light ?? "#005FB8";
  const custom = isCustomAccent(value);
  const [open, setOpen] = useState(false);
  return (
    <SettingRow
      icon={Palette}
      title={t.settings.accent}
      isDefault={isDefault}
      onReset={onReset}
      below={open && <ColorPicker value={value ?? systemColor} onPreview={onPreview} onChange={onChange} />}
    >
      <div role="radiogroup" aria-label={t.settings.accent}>
        <HueOrbit
          presets={ACCENT_PRESETS}
          slots={ACCENT_SLOTS}
          value={value}
          current={value ?? systemColor}
          glow={value ?? systemColor}
          onPreview={onPreview}
          onChange={(accent) => {
            setOpen(false);
            onChange(accent);
          }}
          system={
            <Tooltip content={t.common.followSystem}>
              <button
                type="button"
                role="radio"
                aria-checked={value === null}
                aria-label={t.common.followSystem}
                {...keyboardPick(() => {
                  setOpen(false);
                  onChange(null);
                }, value === null)}
                style={{ backgroundColor: systemColor }}
                className={cn(
                  "relative size-5.5 rounded-full ring-offset-2 ring-offset-card transition-shadow",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  value === null ? "ring-2 ring-foreground/70" : "hover:ring-2 hover:ring-foreground/25",
                )}
              >
                {/* “跟随系统”用字母 A 标出（Auto），与预设色区分。 */}
                <span className="absolute inset-0 flex items-center justify-center text-2xs font-semibold text-white">
                  A
                </span>
              </button>
            </Tooltip>
          }
          custom={<CustomSwatch selected={custom} open={open} color={value} onClick={() => setOpen(!open)} />}
        />
      </div>
    </SettingRow>
  );
}

// ---- 色环（强调色、托盘图标颜色）的外观参数（px），可直接调整 ----
/** 色环整体直径。 */
const ORBIT_SIZE = 128;
/** 色点中心到圆心的距离。 */
const ORBIT_RADIUS = 52;
/** 中心圆直径。 */
const ORBIT_CORE = 42;
/** 预设色色点直径。 */
const ORBIT_DOT = 16;
/** 选中色点的放大倍数。 */
const ORBIT_SELECTED_SCALE = 1.35;

/**
 * 色环上每个位置放什么：数字为预设色列表的下标，`"system"` 为“跟随系统”，`"custom"` 为“自定义”。
 * 从正上方开始顺时针等分排列，数组长度就是位置数。
 */
type OrbitSlot = number | "system" | "custom";

/** 强调色：12 个位置，下标 6 在正下方，“跟随系统”在右下，“自定义”在正下方。 */
const ACCENT_SLOTS: OrbitSlot[] = [0, 1, 2, 3, 4, "system", "custom", 5, 6, 7, 8, 9];

/** 第 `slot` 个位置（共 `count` 个）的 transform：转到对应角度、沿半径推出去，再转回来让内容保持正立。 */
function orbitAt(slot: number, count: number, scale = 1): string {
  const deg = (slot * 360) / count;
  return `rotate(${deg}deg) translateY(-${ORBIT_RADIUS}px) rotate(${-deg}deg) scale(${scale})`;
}

/**
 * 色环上色点的点击和键盘操作：进入这一项后用方向键、Tab 移到哪个色点就立即换成那个颜色，
 * Enter / 空格选定并退回这一项（见 src/lib/keyboard-nav.ts）。预设色的鼠标选色由色环外层的指针事件处理，
 * 传 `mouse = false`。
 */
function keyboardPick(pick: () => void, selected: boolean, mouse = true) {
  return {
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (!selected && isEntered(e.currentTarget) && e.currentTarget.matches(":focus-visible")) pick();
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const keyboard = e.detail === 0;
      if (keyboard || mouse) pick();
      if (keyboard) returnToCard(e.currentTarget);
    },
  };
}

/**
 * 色环：预设色、“跟随系统”和“自定义”排成一圈，中心圆显示当前颜色。
 * 预设色可点击或沿环拖动选择，拖动时只预览，松开才保存。
 */
function HueOrbit({
  presets,
  slots,
  value,
  current,
  glow,
  outlined = false,
  onPreview,
  onChange,
  system,
  custom,
}: {
  presets: { value: string; label: string }[];
  slots: OrbitSlot[];
  value: string | null;
  /** 中心圆的背景（含跟随系统、自定义），可以是渐变。 */
  current: string;
  /** 中心圆光晕的颜色；不传则没有光晕。 */
  glow?: string;
  /** 色点、中心圆加细边框，白色等浅色在浅色背景上也能看清。 */
  outlined?: boolean;
  onPreview: (accent: string) => void;
  onChange: (accent: string) => void;
  system: ReactNode;
  custom: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const coreRef = useRef<HTMLSpanElement>(null);
  const dragging = useRef<string | null>(null);

  // 换色时中心圆轻弹一下。
  useEffect(() => {
    if (reducedMotion()) return;
    coreRef.current?.animate([{ scale: "1" }, { scale: "1.12" }, { scale: "1" }], {
      duration: 320,
      easing: "cubic-bezier(.3,1.5,.5,1)",
    });
  }, [current]);

  // 按指针所在角度选最近的位置；落在“跟随系统”“自定义”的位置上时保持上一个预设色。
  const pick = (e: React.PointerEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const deg = (Math.atan2(e.clientX - box.left - box.width / 2, box.top + box.height / 2 - e.clientY) * 180) / Math.PI;
    const n = slots.length;
    const item = slots[((Math.round((deg * n) / 360) % n) + n) % n];
    if (typeof item !== "number") return;
    const next = presets[item].value;
    if (next !== dragging.current) onPreview(next);
    dragging.current = next;
  };

  return (
    <div
      ref={ref}
      className="relative shrink-0 cursor-grab touch-none rounded-full active:cursor-grabbing"
      style={{ width: ORBIT_SIZE, height: ORBIT_SIZE }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = value;
        pick(e);
      }}
      onPointerMove={(e) => dragging.current !== null && e.buttons === 1 && pick(e)}
      // 松手释放捕获和意外丢失捕获（如拖动中窗口失焦）都在这里结束，保证预览的颜色会被保存（同 ColorPicker）。
      onLostPointerCapture={() => {
        if (dragging.current) onChange(dragging.current);
        dragging.current = null;
      }}
    >
      <span
        ref={coreRef}
        aria-hidden
        className={cn(
          "absolute top-1/2 left-1/2 rounded-full transition-[background,box-shadow] duration-250",
          outlined && "border border-border",
        )}
        style={{
          width: ORBIT_CORE,
          height: ORBIT_CORE,
          margin: -ORBIT_CORE / 2,
          // 背景只铺到边框内侧，免得浅色从半透明边框透出来形成毛边。
          background: `${current} padding-box`,
          boxShadow: glow ? `0 6px 18px -4px color-mix(in srgb, ${glow} 70%, transparent)` : undefined,
        }}
      />
      {slots.map((item, slot) => {
        if (typeof item !== "number") {
          // “跟随系统”“自定义”自己处理点击，不参与拖动选色。
          return (
            <span
              key={item}
              className="absolute top-1/2 left-1/2 -m-[11px] flex"
              style={{ transform: orbitAt(slot, slots.length) }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {item === "system" ? system : custom}
            </span>
          );
        }
        const preset = presets[item];
        const selected = value === preset.value;
        return (
          <Tooltip key={preset.value} content={preset.label}>
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={preset.label}
              {...keyboardPick(() => onChange(preset.value), selected, false)}
              className={cn(
                "absolute top-1/2 left-1/2 rounded-full",
                outlined && "border border-border bg-clip-padding",
                "transition-[transform,box-shadow] duration-350 ease-[cubic-bezier(.3,1.5,.5,1)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
              style={{
                width: ORBIT_DOT,
                height: ORBIT_DOT,
                margin: -ORBIT_DOT / 2,
                backgroundColor: preset.value,
                transform: orbitAt(slot, slots.length, selected ? ORBIT_SELECTED_SCALE : 1),
                // 选中环用前景色，白色、黑色预设在任意背景上也看得见。
                boxShadow: selected
                  ? `0 0 0 2px var(--card), 0 0 0 3.5px ${outlined ? "var(--foreground)" : preset.value}`
                  : undefined,
              }}
            />
          </Tooltip>
        );
      })}
    </div>
  );
}

export const TRAY_STYLES: SelectOption<TrayStyle>[] = [
  { value: "speaker", label: t.settings.trayStyles.speaker, icon: Volume2 },
  { value: "headphones", label: t.settings.trayStyles.headphones, icon: Headphones },
  { value: "note", label: t.settings.trayStyles.note, icon: Music },
  { value: "number", label: t.settings.trayStyles.number, icon: Hash },
];

/** 托盘图标颜色：`null` 跟随任务栏（深色任务栏为白色，浅色为黑色）。偏亮的颜色在深色任务栏上更清楚。 */
const TRAY_COLORS: { value: string; label: string }[] = [
  { value: "#FFFFFF", label: t.colors.white },
  { value: "#000000", label: t.colors.black },
  { value: "#60CDFF", label: t.colors.blue },
  { value: "#6CCB5F", label: t.colors.green },
  { value: "#FFD400", label: t.colors.yellow },
  { value: "#FF8C00", label: t.colors.orange },
  { value: "#FF4F5E", label: t.colors.red },
  { value: "#C8A2FF", label: t.colors.purple },
];

/** “跟随任务栏”的色块：左上白、右下黑。分界留 2% 过渡，避免斜线锯齿。 */
const TRAY_AUTO_BACKGROUND = "linear-gradient(135deg, #FFFFFF 0 49%, #1C1C1C 51% 100%)";

/** 托盘图标颜色：按白 → 蓝 → 紫 → 红 →（跟随任务栏、自定义）→ 橙 → 黄 → 绿 → 黑排成一圈，共 10 个位置。 */
const TRAY_SLOTS: OrbitSlot[] = [0, 2, 7, 6, "system", "custom", 5, 4, 3, 1];

/**
 * 托盘图标颜色设置行：右侧为色环（预设色、跟随任务栏、自定义颜色），自定义取色器展开在下方。
 */
export function TrayColorSetting({
  value,
  isDefault,
  onReset,
  onChange,
  onPreview,
}: {
  value: string | null;
  isDefault?: boolean;
  onReset?: () => void;
  onChange: (color: string | null) => void;
  onPreview: (color: string) => void;
}) {
  const custom = value !== null && !TRAY_COLORS.some((s) => s.value === value);
  const [open, setOpen] = useState(false);
  return (
    <SettingRow
      icon={Paintbrush}
      title={t.settings.trayColor}
      isDefault={isDefault}
      onReset={onReset}
      // 托盘图标在保存后才重绘；拖动期间只更新色环中心的颜色。
      below={open && <ColorPicker value={value ?? "#FFFFFF"} onPreview={onPreview} onChange={onChange} />}
    >
      <div role="radiogroup" aria-label={t.settings.trayColorLabel}>
        <HueOrbit
          presets={TRAY_COLORS}
          slots={TRAY_SLOTS}
          value={value}
          current={value ?? TRAY_AUTO_BACKGROUND}
          outlined
          onPreview={onPreview}
          onChange={(color) => {
            setOpen(false);
            onChange(color);
          }}
          system={
            <Tooltip content={t.settings.trayColorAuto}>
              <button
                type="button"
                role="radio"
                aria-checked={value === null}
                aria-label={t.settings.trayColorAuto}
                {...keyboardPick(() => {
                  setOpen(false);
                  onChange(null);
                }, value === null)}
                style={{ background: `${TRAY_AUTO_BACKGROUND} padding-box` }}
                className={cn(
                  "relative size-5.5 rounded-full border border-border ring-offset-2 ring-offset-card transition-shadow",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  value === null ? "ring-2 ring-foreground/70" : "hover:ring-2 hover:ring-foreground/25",
                )}
              />
            </Tooltip>
          }
          custom={<CustomSwatch selected={custom} open={open} color={value} onClick={() => setOpen(!open)} />}
        />
      </div>
    </SettingRow>
  );
}

const POPUP_DIRECTIONS: SelectOption<PopupDirection>[] = [
  { value: "auto", label: t.settings.popupDirections.auto, icon: WandSparkles },
  { value: "fromBottom", label: t.settings.popupDirections.fromBottom, icon: ArrowUp },
  { value: "fromTop", label: t.settings.popupDirections.fromTop, icon: ArrowDown },
  { value: "fromLeft", label: t.settings.popupDirections.fromLeft, icon: ArrowRight },
  { value: "fromRight", label: t.settings.popupDirections.fromRight, icon: ArrowLeft },
];

const PANEL_DRAGS: SelectOption<PanelDrag>[] = [
  { value: "never", label: t.settings.panelDrags.never, icon: CircleOff },
  { value: "pinned", label: t.settings.panelDrags.pinned, icon: Pin },
  { value: "always", label: t.settings.panelDrags.always, icon: Hand },
];

const POPUP_STYLES: SelectOption<PopupStyle>[] = [
  { value: "slide", label: t.settings.popupStyles.slide, icon: ChevronsUp },
  { value: "slideFromEdge", label: t.settings.popupStyles.slideFromEdge, icon: ArrowUpFromLine },
  { value: "none", label: t.settings.popupStyles.none, icon: CircleOff },
];

/** 档位滑块从左到右由慢到快。 */
const POPUP_SPEEDS: SelectOption<PopupSpeed>[] = [
  { value: "slow", label: t.settings.popupSpeeds.slow },
  { value: "normal", label: t.settings.popupSpeeds.normal },
  { value: "fast", label: t.settings.popupSpeeds.fast },
];

/** 档位滑块从左到右由少到多。 */
const MOTIONS: SelectOption<MotionLevel>[] = [
  { value: "off", label: t.settings.motions.off },
  { value: "reduced", label: t.settings.motions.reduced },
  { value: "full", label: t.settings.motions.full },
];

const TEXT_OVERFLOWS: SelectOption<TextOverflow>[] = [
  { value: "marquee", label: t.settings.textOverflows.marquee },
  { value: "ellipsis", label: t.settings.textOverflows.ellipsis },
];

/** 档位滑块从左到右由方到圆。 */
export const CORNERS: SelectOption<CornerStyle>[] = [
  { value: "square", label: t.settings.cornerStyles.square },
  { value: "slight", label: t.settings.cornerStyles.slight },
  { value: "standard", label: t.settings.cornerStyles.standard },
  { value: "round", label: t.settings.cornerStyles.round },
];

/** 档位滑块从左到右由密到疏。 */
export const DENSITIES: SelectOption<Density>[] = [
  { value: "compact", label: t.settings.densities.compact },
  { value: "standard", label: t.settings.densities.standard },
  { value: "spacious", label: t.settings.densities.spacious },
  { value: "extraSpacious", label: t.settings.densities.extraSpacious },
];

export const SLIDER_STYLES: SelectOption<SliderStyle>[] = [
  { value: "classic", label: t.settings.sliderStyles.classic },
  { value: "capsule", label: t.settings.sliderStyles.capsule },
];

/** 档位滑块从左到右由细到粗。 */
const SLIDER_TRACKS: SelectOption<TrackThickness>[] = [
  { value: "thin", label: t.settings.sliderTracks.thin },
  { value: "standard", label: t.settings.sliderTracks.standard },
  { value: "thick", label: t.settings.sliderTracks.thick },
];

/** 与后端 `config::FONT_SCALE_RANGE` 保持一致。 */
export const FONT_SCALE_RANGE = [90, 120] as const;

/** 与后端 `config::WHEEL_STEP_RANGE` 保持一致。 */
export const MIN_WHEEL_STEP = 1;
export const MAX_WHEEL_STEP = 100;

/** 数值设置的档位，旁边的数字框仍可填范围内的任意值。 */
const presets = (values: number[]): PresetOption[] =>
  values.map((value) => ({ value, label: String(value) }));
export const WHEEL_STEP_PRESETS = presets([1, 2, 5, 10, 20]);

/** 字号每 5% 一档，范围内的值都在档位上。 */
export const FONT_SCALE_PRESETS = presets([90, 95, 100, 105, 110, 115, 120]);

/** 与后端 `SMART_SECONDS_RANGE` 保持一致。 */
const MIN_SECONDS = 10;
const MAX_SECONDS = 600;
const SECONDS_PRESETS = presets([10, 30, 60, 120, 300, 600]);

/** 托盘区停留多久后预加载（毫秒），与后端 `PREWARM_DELAY_RANGE` 保持一致。 */
const MAX_PREWARM_DELAY = 1000;

/** 与后端 `LOAD_TIMEOUT_RANGE` 保持一致。 */
const MIN_LOAD_TIMEOUT = 1;
const MAX_LOAD_TIMEOUT = 30;

/** 与后端 `animation::FPS_RANGE` 保持一致。 */
const MIN_FPS = 30;
const MAX_FPS = 240;
const FPS_PRESETS: PresetOption[] = [
  { value: null, label: t.settings.followScreen },
  ...presets([30, 60, 120, 144, 240]),
];

/** 与后端 `config::WIDTH_RANGE` 保持一致。 */
const MIN_WIDTH = 200;
const MAX_WIDTH = 800;
const SIZE_STEP = 10;
/**
 * 与后端 `config::MIN_HEIGHT_PERCENT_RANGE`、`MAX_HEIGHT_PERCENT_RANGE` 保持一致：
 * 最小高度、最大高度占屏幕高度的百分比。
 */
const MIN_HEIGHT_PERCENT_RANGE = [0, 100] as const;
const MAX_HEIGHT_PERCENT_RANGE = [20, 100] as const;
export const PERCENT_STEP = 5;

/**
 * 窗口尺寸设置（窗口宽度为像素，最小高度、最大高度为屏幕高度的百分比）：拖动时只更新显示的数字，松手后
 * 保存并调整窗口（键盘调节时 Radix 在按键松开时触发 `onValueCommit`）。点击数字可直接输入，回车或失焦确认。
 */
function SizeSetting({
  icon,
  title,
  help,
  value,
  defaultValue,
  min,
  max,
  step = SIZE_STEP,
  unit = "px",
  onCommit,
  onPreview,
}: {
  icon: LucideIcon;
  title: string;
  help?: string;
  value: number;
  defaultValue: number | undefined;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onCommit: (value: number) => void;
  /** 拖动中预览（不保存），松手后仍由 `onCommit` 保存。 */
  onPreview?: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (next: number) => {
    setDraft(next);
    if (next !== value) onCommit(next);
  };

  return (
    <SettingRow
      icon={icon}
      title={title}
      help={help}
      isDefault={defaultValue === undefined || draft === defaultValue}
      onReset={() => defaultValue !== undefined && onCommit(defaultValue)}
      below={
        <Slider
          label={title}
          value={draft}
          min={min}
          max={max}
          step={step}
          onChange={(next) => {
            setDraft(next);
            onPreview?.(next);
          }}
          onCommit={commit}
        />
      }
    >
      <span className="flex items-center gap-1.5">
        <NumberInput
          label={fmt(t.settings.sizeInput, { title, min, max, unit })}
          value={draft}
          min={min}
          max={max}
          step={step}
          onCommit={(next) => next !== null && commit(next)}
        />
        {unit}
      </span>
    </SettingRow>
  );
}

export function WidthSetting({
  value,
  defaultValue,
  onCommit,
}: {
  value: number;
  defaultValue: number | undefined;
  onCommit: (width: number) => void;
}) {
  return (
    <SizeSetting
      icon={MoveHorizontal}
      title={t.settings.windowWidth}
      value={value}
      defaultValue={defaultValue}
      min={MIN_WIDTH}
      max={MAX_WIDTH}
      onCommit={onCommit}
    />
  );
}

/**
 * 开机自启。状态直接读写系统中的注册，不经过设置文件。首次运行时在快速入门中选择，没有默认值。
 */
export function AutostartSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    commands.getAutostart().then(setEnabled);
  }, []);

  const change = async (next: boolean) => {
    setEnabled(next);
    const result = await commands.setAutostart(next);
    if (result.status === "error") {
      setError(result.error.message);
      setEnabled(await commands.getAutostart());
    } else {
      setError(null);
    }
  };

  if (enabled === null) return null;
  return (
    <SettingRow
      icon={Power}
      title={t.settings.autostart}
      below={error && <p className="text-xs text-destructive">{error}</p>}
    >
      <Switch label={t.settings.autostart} checked={enabled} onChange={(next) => void change(next)} />
    </SettingRow>
  );
}

/** 自动检查新版本的开关（“常规”页和快速入门最后一步）。 */
export function UpdateCheckSetting() {
  const enabled = useSettingsStore((s) => s.settings?.updateCheck);
  const defaultValue = useSettingsStore((s) => s.defaults?.updateCheck);
  const save = useSettingsStore((s) => s.save);
  if (enabled === undefined) return null;
  return (
    <SettingRow
      icon={RefreshCw}
      title={t.settings.updateCheck}
      description={t.settings.updateCheckHelp}
      isDefault={defaultValue === undefined || enabled === defaultValue}
      onReset={() => defaultValue !== undefined && void save({ updateCheck: defaultValue })}
    >
      <Switch
        label={t.settings.updateCheck}
        checked={enabled}
        onChange={(updateCheck) => void save({ updateCheck })}
      />
    </SettingRow>
  );
}

/** 已置顶或已隐藏的应用列表，每项右侧一个取消按钮。 */
function SavedAppList({
  apps,
  actionLabel,
  onAction,
}: {
  apps: SavedApp[];
  actionLabel: string;
  onAction: (appId: string) => void;
}) {
  return (
    <ul className="flex flex-col">
      {apps.map((app) => (
        <li key={app.appId} className="flex items-center justify-between gap-2 py-0.5">
          <OverflowText title={app.appId} onlyWhenTruncated={false}>
            {app.name}
          </OverflowText>
          <button
            type="button"
            onClick={() => onAction(app.appId)}
            className="relative isolate shrink-0 rounded-md px-2 py-0.5 text-xs text-primary hover:bg-accent"
          >
            <Ripple />
            {actionLabel}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 标题栏按钮：点亮的显示在主界面标题栏中。 */
type TitleBarPatch = Partial<
  Pick<Settings, "showPinButton" | "showGroupButton" | "showSceneButton" | "showSettingsButton">
>;

export function TitleBarButtons({
  pin,
  group,
  scene,
  settings,
  onChange,
}: {
  pin: boolean;
  group: boolean;
  scene: boolean;
  settings: boolean;
  onChange: (patch: TitleBarPatch) => void;
}) {
  const buttons = [
    {
      label: t.common.saveScene,
      hint: t.settings.saveSceneHint,
      icon: <BookmarkPlus size={16} />,
      on: scene,
      toggle: () => onChange({ showSceneButton: !scene }),
    },
    {
      label: t.common.newGroup,
      hint: t.settings.newGroupHint,
      icon: <FolderPlus size={16} />,
      on: group,
      toggle: () => onChange({ showGroupButton: !group }),
    },
    {
      label: t.common.pinWindow,
      hint: t.settings.pinWindowHint,
      icon: <Pin size={16} />,
      on: pin,
      toggle: () => onChange({ showPinButton: !pin }),
    },
    {
      label: t.common.settings,
      hint: t.settings.settingsButtonHint,
      icon: <SettingsIcon size={16} />,
      on: settings,
      toggle: () => onChange({ showSettingsButton: !settings }),
    },
  ];
  return (
    <span className="flex items-center gap-1">
      {buttons.map((b) => (
        <Tooltip
          key={b.label}
          content={`${fmt(b.on ? t.settings.titleButtonHide : t.settings.titleButtonShow, { label: b.label })}\n${b.hint}`}
        >
          <button
            type="button"
            aria-pressed={b.on}
            aria-label={fmt(t.settings.titleButtonShow, { label: b.label })}
            onClick={b.toggle}
            className={cn(
              "relative isolate inline-flex size-8 items-center justify-center rounded-md border transition-colors",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              b.on
                ? "border-primary/50 bg-primary/12 text-primary hover:bg-primary/18"
                : "border-border text-muted-foreground/60 hover:bg-accent hover:text-muted-foreground",
            )}
          >
            <Ripple />
            {b.icon}
          </button>
        </Tooltip>
      ))}
    </span>
  );
}

type AppCardPatch = Partial<Pick<Settings, "showAppNames" | "showPlayingIcon" | "showAppInfo">>;

/**
 * 主面板应用卡片的示例：点名称、播放图标、补充信息来显示或隐藏，与“标题栏按钮”一样点哪个切哪个。
 * 隐藏的部位仍留在原处，画成虚线框、变浅，方便再点回来。不显示名称时另外两项也不显示（见 `VolumeRow`
 * 的 `hideName`），置灰不能点；用 `aria-disabled` 而不是 `disabled`，悬停时仍能看到原因。
 */
function AppCardPreview({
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
  const part = (
    on: boolean,
    label: string,
    hint: string,
    toggle: () => void,
    content: ReactNode,
    needsName = true,
  ) => {
    const blocked = needsName && !name;
    return (
      <Tooltip
        content={
          blocked
            ? t.settings.appCardNeedsName
            : `${fmt(on ? t.settings.appCardHide : t.settings.appCardShow, { label })}\n${hint}`
        }
      >
        <button
          type="button"
          aria-pressed={on}
          aria-disabled={blocked || undefined}
          aria-label={fmt(t.settings.appCardShow, { label })}
          onClick={blocked ? undefined : toggle}
          className={cn(
            "relative isolate -mx-1 flex max-w-full items-center rounded-sm border px-1 transition-colors",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            blocked
              ? "cursor-not-allowed border-dashed border-border opacity-35"
              : on
                ? "border-transparent hover:border-primary/50 hover:bg-primary/8"
                : "border-dashed border-muted-foreground/40 opacity-45 hover:bg-accent hover:opacity-70",
          )}
        >
          {!blocked && <Ripple />}
          {content}
        </button>
      </Tooltip>
    );
  };
  const sampleInfo = `${fmt(t.common.outputTo, { name: t.settings.appCardSampleDevice })} · ${fmt(t.common.soundCount, { count: 2 })}`;
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5">
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary"
      >
        <Music size={18} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex items-center gap-1.5">
          {part(
            playing,
            t.settings.appCardParts.playing,
            t.settings.showPlayingIconHelp,
            () => onChange({ showPlayingIcon: !playing }),
            <PlayingIcon size={14} className="text-primary" />,
          )}
          {part(
            name,
            t.settings.appCardParts.name,
            t.settings.showAppNamesHelp,
            () => onChange({ showAppNames: !name }),
            <span className="text-sm font-semibold">{t.settings.appCardSample}</span>,
            false,
          )}
        </span>
        {part(
          info,
          t.settings.appCardParts.info,
          t.settings.showAppInfoHelp,
          () => onChange({ showAppInfo: !info }),
          <OverflowText className="text-xs text-muted-foreground">{sampleInfo}</OverflowText>,
        )}
        {/* 音量条只是示意，不能拖。 */}
        <span aria-hidden className="mt-1 flex w-full items-center gap-2 text-muted-foreground">
          <Volume2 size={14} className="shrink-0" />
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
            <span className="block h-full w-3/5 rounded-full bg-primary/70" />
          </span>
        </span>
      </div>
    </div>
  );
}

const SYSTEM_PAGES: { page: SystemSettingsPage; label: string }[] = [
  { page: "volumeMixer", label: t.common.volumeMixer },
  { page: "sound", label: t.common.soundSettings },
  { page: "soundControlPanel", label: t.common.moreSoundSettings },
];

/** “输出设备”页标题右侧：打开 Windows 设置中的音量合成器和声音设置（同任务栏音量图标的右键菜单）。 */
function SystemSoundLinks() {
  const [error, setError] = useState<string | null>(null);
  const open = async (page: SystemSettingsPage) => {
    const result = await commands.openSystemSettings(page);
    setError(result.status === "error" ? result.error.message : null);
  };
  return (
    <nav aria-label={t.settings.systemLinks} className="flex shrink-0 flex-col items-end">
      <span className="flex items-center gap-1">
        {SYSTEM_PAGES.map(({ page, label }) => (
          <button
            key={page}
            type="button"
            onClick={() => void open(page)}
            className={cn(
              // 内边距较小：三个链接和“恢复默认”要和页面标题放在同一行。
              "relative isolate inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs text-primary",
              "hover:bg-accent",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            )}
          >
            <Ripple />
            {label}
            <ExternalLink size={11} aria-hidden className="shrink-0" />
          </button>
        ))}
      </span>
      {error && <span className="text-11 text-destructive">{error}</span>}
    </nav>
  );
}

/**
 * 各页“恢复默认”恢复的设置项。只含偏好，不含置顶、隐藏、分组、场景、重命名、常用设备，以及应用和
 * 设备记录这些用户数据；开机自启以系统中的注册为准，也不在其中。“应用”“关于”页没有可以恢复的设置。
 */
const PAGE_DEFAULTS: Partial<Record<PageKey, { keys: (keyof Settings)[]; note?: string }>> = {
  general: {
    keys: ["updateCheck", "volumeFeedback", "unmuteOnVolumeChange"],
    note: t.settings.resetPageNotes.general,
  },
  appearance: {
    keys: [
      "theme",
      "font",
      "accent",
      "corners",
      "fontScale",
      "density",
      "windowWidth",
      "windowMinHeightPercent",
      "windowMaxHeightPercent",
      "sliderStyle",
      "sliderTrack",
      "sliderFollowCorners",
      "sliderPressMorph",
      "textOverflow",
    ],
  },
  main: {
    keys: [
      "showTitle",
      "showSceneButton",
      "showGroupButton",
      "showPinButton",
      "showSettingsButton",
      "panelDrag",
      "showMasterTitle",
      "masterAtBottom",
      "showAppNames",
      "showPlayingIcon",
      "showAppInfo",
      "appsReversed",
    ],
  },
  animation: {
    keys: ["popupDirection", "popupStyle", "popupSpeed", "popupGuard", "bounce", "motion", "animationFps"],
  },
  outputs: {
    keys: [
      "outputRow",
      "outputButtonStyle",
      "outputButtonName",
      "outputButtonIcon",
      "outputMoreButton",
    ],
    note: t.settings.resetPageNotes.outputs,
  },
  amp: { keys: ["ampMode", "ampAllowExtended", "ampLimiter", "ampDuckPercent", "reduceMode"] },
  tray: {
    keys: [
      "trayStyle",
      "trayColor",
      "taskbarWheel",
      "wheelStep",
      "wheelOsd",
      "wheelFeedback",
      "wheelFeedbackQuietWhenPlaying",
    ],
  },
  shortcuts: {
    keys: [
      "shortcutToggleWindow",
      "shortcutOpenSettings",
      "shortcutNextOutput",
      "shortcutVolumeUp",
      "shortcutVolumeDown",
      "shortcutToggleMute",
      "wheelModifierMaster",
      "wheelModifierApp",
    ],
    note: t.settings.resetPageNotes.shortcuts,
  },
  advanced: {
    keys: [
      "windowPolicy",
      "smartReleaseSeconds",
      "prewarmOnHover",
      "prewarmDelayMs",
      "hardwareAcceleration",
      "loadTimeoutSeconds",
    ],
  },
};

/**
 * “高级 › 调试”：添加虚拟的发声应用和输出设备，查看应用或设备很多时的界面（见
 * src-tauri/src/debug_virtual.rs）。数量只保存在后端内存中，重启后清零。
 */
function DebugSettings({ children }: { children?: ReactNode }) {
  const [counts, setCounts] = useState<VirtualAudio | null>(null);
  useEffect(() => {
    void commands.getVirtualAudio().then(setCounts);
  }, []);
  if (!counts) return null;
  const set = (patch: Partial<VirtualAudio>) => {
    const next = { ...counts, ...patch };
    setCounts(next);
    void commands.setVirtualAudio(next.apps, next.outputs);
  };
  return (
    <SettingsGroup label={t.settings.groups.debug}>
      {children}
      <SettingRow
        icon={LayoutGrid}
        title={t.settings.virtualApps}
        description={t.settings.virtualHelp}
        isDefault={counts.apps === 0}
        onReset={() => set({ apps: 0 })}
      >
        <NumberInput
          label={t.settings.virtualApps}
          value={counts.apps}
          min={0}
          max={counts.max}
          step={1}
          onCommit={(apps) => apps !== null && set({ apps })}
        />
      </SettingRow>
      <SettingRow
        icon={Speaker}
        title={t.settings.virtualOutputs}
        isDefault={counts.outputs === 0}
        onReset={() => set({ outputs: 0 })}
      >
        <NumberInput
          label={t.settings.virtualOutputs}
          value={counts.outputs}
          min={0}
          max={counts.max}
          step={1}
          onCommit={(outputs) => outputs !== null && set({ outputs })}
        />
      </SettingRow>
    </SettingsGroup>
  );
}

/** 页面标题右侧的“恢复默认”。本页已是默认设置时置灰（不隐藏，免得找不到）。 */
function ResetPageButton({
  page,
  changed,
  onClick,
}: {
  page: string;
  changed: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip content={changed ? fmt(t.settings.resetPageLabel, { page }) : t.settings.resetPageNone}>
      <button
        type="button"
        // 用 aria-disabled 而不是 disabled：禁用的按钮收不到悬停，看不到原因。
        aria-disabled={!changed}
        onClick={() => changed && onClick()}
        className={cn(
          "relative isolate inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-xs",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          changed ? "text-primary hover:bg-accent" : "cursor-default text-muted-foreground/60",
        )}
      >
        <Ripple disabled={!changed} />
        <RotateCcw size={12} aria-hidden className="shrink-0" />
        {t.settings.resetPage}
      </button>
    </Tooltip>
  );
}

type PageKey =
  | "general"
  | "appearance"
  | "main"
  | "animation"
  | "outputs"
  | "apps"
  | "amp"
  | "tray"
  | "shortcuts"
  | "advanced"
  | "about";

/** 左侧目录，顺序即显示顺序。按设置的对象分组：想改什么就去哪一页。 */
const PAGES: { key: PageKey; label: string; icon: LucideIcon }[] = [
  { key: "general", label: t.settings.pages.general, icon: SlidersHorizontal },
  { key: "appearance", label: t.settings.pages.appearance, icon: Palette },
  { key: "main", label: t.settings.pages.main, icon: AppWindow },
  { key: "animation", label: t.settings.pages.animation, icon: Clapperboard },
  { key: "outputs", label: t.common.outputDevices, icon: Speaker },
  { key: "apps", label: t.settings.pages.apps, icon: LayoutGrid },
  { key: "amp", label: t.amp.page, icon: Zap },
  { key: "tray", label: t.settings.pages.tray, icon: PanelBottom },
  { key: "shortcuts", label: t.settings.pages.shortcuts, icon: Keyboard },
  { key: "advanced", label: t.settings.pages.advanced, icon: Wrench },
  { key: "about", label: t.settings.pages.about, icon: Info },
];

/**
 * 设置页，在单独的设置窗口中显示（见 src-tauri/src/settings_window.rs）：左侧目录，
 * 右侧为当前一页，内容超出时滚动。每页分成几张卡片，依赖上一项的设置缩进挂在它下面。
 */
export function SettingsPage({
  onClose,
  onQuickStart,
}: {
  onClose: () => void;
  /** “关于”页重新打开快速入门。 */
  onQuickStart: () => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const error = useSettingsStore((s) => s.error);
  const save = useSettingsStore((s) => s.save);
  const preview = useSettingsStore((s) => s.preview);
  const deleteScene = useSettingsStore((s) => s.deleteScene);
  const isPage = (key: unknown): key is PageKey => PAGES.some((p) => p.key === key);
  // 打开时可以指定先显示哪一页（主界面右键“打开设备列表”），已打开时由事件切换。
  const [page, setPage] = useState<PageKey>(() =>
    isPage(window.__SETTINGS_PAGE__) ? window.__SETTINGS_PAGE__ : "general",
  );
  useEffect(() => {
    const unlisten = events.settingsPage.listen((e) => isPage(e.payload.page) && setPage(e.payload.page));
    return () => void unlisten.then((fn) => fn());
  }, []);
  const update = useUpdateStatus();
  /** 有新版本且没有关闭更新提醒：目录的“关于”右侧显示“新版本”。 */
  const updateNotice = !!settings?.updateCheck && !!update?.available;
  const [refreshRate, setRefreshRate] = useState<number | null>(null);
  /** 本次在设置页改过“硬件加速”，提示需要重启。 */
  const [restartNeeded, setRestartNeeded] = useState(false);
  useEffect(() => {
    commands.getRefreshRate().then(setRefreshRate);
  }, []);
  // Esc：焦点在右侧页面里时先回到左侧导航，再按一次关闭设置窗口。对话框、下拉框、录入快捷键、拖动常用设备、
  // 进入了的设置项（见 src/lib/keyboard-nav.ts）由它们先处理（阻止冒泡或标记已处理），输入框里只取消输入。
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTextInput(e.target)) return;
      if (e.target instanceof Node && contentRef.current?.contains(e.target)) {
        navRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.focus();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  // 用键盘在左侧导航选中页面后，焦点进入页面的第一项。等新页面渲染完再移，所以先记下。
  const focusPanel = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusPanel.current) return;
    const frame = requestAnimationFrame(() => {
      focusPanel.current = false;
      if (panelRef.current) focusFirstCard(panelRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [page]);

  /** 某项是否为默认值；默认值尚未读取时视为默认，不显示“恢复默认”。 */
  const isDefault = <K extends keyof NonNullable<typeof settings>>(key: K) =>
    !settings || !defaults || settings[key] === defaults[key];
  const reset = <K extends keyof NonNullable<typeof settings>>(key: K) =>
    defaults && save({ [key]: defaults[key] });
  const current = PAGES.find((p) => p.key === page) ?? PAGES[0];
  const pageDefaults = PAGE_DEFAULTS[page];
  const pageChanged =
    !!settings && !!defaults && !!pageDefaults?.keys.some((key) => settings[key] !== defaults[key]);
  const [confirmingReset, setConfirmingReset] = useState(false);
  // 页面滚到顶或底后还往外滚：右侧内容在滚动区里弹。
  const pageRef = useRef<HTMLDivElement>(null);
  const onPageWheel = useOverscrollBounce(pageRef);
  /** 把本页的设置恢复为默认值，一次保存。 */
  const resetPage = () => {
    setConfirmingReset(false);
    if (!settings || !defaults || !pageDefaults) return;
    // 硬件加速重启后才生效，与单独修改这一项时一样提示。
    const hardware = pageDefaults.keys.includes("hardwareAcceleration");
    if (hardware && settings.hardwareAcceleration !== defaults.hardwareAcceleration) {
      setRestartNeeded(true);
    }
    void save(Object.fromEntries(pageDefaults.keys.map((key) => [key, defaults[key]])));
  };

  const content = (s: NonNullable<typeof settings>) => {
    switch (page) {
      case "general":
        return (
          <>
            <SettingsGroup label={t.settings.groups.startup}>
              <AutostartSetting />
              <UpdateCheckSetting />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.sound}>
              <SettingRow
                icon={Bell}
                title={t.settings.volumeFeedback}
                isDefault={isDefault("volumeFeedback")}
                onReset={() => reset("volumeFeedback")}
              >
                <Switch
                  label={t.settings.volumeFeedback}
                  checked={s.volumeFeedback}
                  onChange={(volumeFeedback) => save({ volumeFeedback })}
                />
              </SettingRow>
              <SettingRow
                icon={Volume2}
                title={t.settings.unmuteOnVolumeChange}
                help={t.settings.unmuteOnVolumeChangeHelp}
                isDefault={isDefault("unmuteOnVolumeChange")}
                onReset={() => reset("unmuteOnVolumeChange")}
              >
                <Switch
                  label={t.settings.unmuteOnVolumeChange}
                  checked={s.unmuteOnVolumeChange}
                  onChange={(unmuteOnVolumeChange) => save({ unmuteOnVolumeChange })}
                />
              </SettingRow>
            </SettingsGroup>
          </>
        );
      case "appearance":
        return (
          <>
            <SettingsGroup label={t.settings.groups.colors}>
              <SettingRow
                icon={SunMoon}
                title={t.settings.theme}
                isDefault={isDefault("theme")}
                onReset={() => reset("theme")}
              >
                <NotchSlider
                  label={t.settings.theme}
                  value={s.theme}
                  options={THEMES}
                  onChange={(theme) => save({ theme })}
                />
              </SettingRow>
              <SettingRow
                icon={Type}
                title={t.settings.font}
                isDefault={isDefault("font")}
                onReset={() => reset("font")}
              >
                <NotchSlider
                  label={t.settings.font}
                  value={s.font}
                  options={FONTS}
                  onChange={(font) => save({ font })}
                />
              </SettingRow>
              <AccentSetting
                value={s.accent}
                isDefault={isDefault("accent")}
                onReset={() => reset("accent")}
                onChange={(accent) => save({ accent })}
                onPreview={(accent) => preview({ accent })}
              />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.shape}>
              <SettingRow
                icon={SquareRoundCorner}
                title={t.settings.corners}
                help={t.settings.cornersHelp}
                isDefault={isDefault("corners")}
                onReset={() => reset("corners")}
              >
                <NotchSlider
                  label={t.settings.corners}
                  value={s.corners}
                  options={CORNERS}
                  onChange={(corners) => save({ corners })}
                />
              </SettingRow>
              <SettingRow
                icon={ALargeSmall}
                title={t.settings.fontScale}
                help={t.settings.fontScaleHelp}
                isDefault={isDefault("fontScale")}
                onReset={() => reset("fontScale")}
                below={
                  <PresetSlider
                    label={t.settings.fontScale}
                    value={s.fontScale}
                    presets={FONT_SCALE_PRESETS}
                    onChange={(fontScale) => fontScale !== null && save({ fontScale })}
                  />
                }
              >
                <span className="flex items-center gap-1.5">
                  <NumberInput
                    label={fmt(t.settings.sizeInput, {
                      title: t.settings.fontScale,
                      min: FONT_SCALE_RANGE[0],
                      max: FONT_SCALE_RANGE[1],
                      unit: "%",
                    })}
                    value={s.fontScale}
                    min={FONT_SCALE_RANGE[0]}
                    max={FONT_SCALE_RANGE[1]}
                    step={PERCENT_STEP}
                    onCommit={(fontScale) => fontScale !== null && save({ fontScale })}
                  />
                  %
                </span>
              </SettingRow>
              <SettingRow
                icon={Rows3}
                title={t.settings.density}
                help={t.settings.densityHelp}
                isDefault={isDefault("density")}
                onReset={() => reset("density")}
              >
                <NotchSlider
                  label={t.settings.density}
                  value={s.density}
                  options={DENSITIES}
                  onChange={(density) => save({ density })}
                />
              </SettingRow>
              <WidthSetting
                value={s.windowWidth}
                defaultValue={defaults?.windowWidth}
                onCommit={(windowWidth) => save({ windowWidth })}
              />
              <SizeSetting
                icon={FoldVertical}
                title={t.settings.windowMinHeight}
                help={t.settings.windowMinHeightHelp}
                value={s.windowMinHeightPercent}
                defaultValue={defaults?.windowMinHeightPercent}
                min={MIN_HEIGHT_PERCENT_RANGE[0]}
                max={MIN_HEIGHT_PERCENT_RANGE[1]}
                step={PERCENT_STEP}
                unit="%"
                onCommit={(windowMinHeightPercent) => save({ windowMinHeightPercent })}
              />
              <SizeSetting
                icon={UnfoldVertical}
                title={t.settings.windowMaxHeight}
                help={t.settings.windowMaxHeightHelp}
                value={s.windowMaxHeightPercent}
                defaultValue={defaults?.windowMaxHeightPercent}
                min={MAX_HEIGHT_PERCENT_RANGE[0]}
                max={MAX_HEIGHT_PERCENT_RANGE[1]}
                step={PERCENT_STEP}
                unit="%"
                onCommit={(windowMaxHeightPercent) => save({ windowMaxHeightPercent })}
              />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.sliderText}>
              <SettingRow
                icon={GitCommitHorizontal}
                title={t.settings.sliderStyle}
                help={t.settings.sliderStyleHelp}
                isDefault={isDefault("sliderStyle")}
                onReset={() => reset("sliderStyle")}
                sub={
                  <SubSettings>
                    <SettingRow
                      title={t.settings.sliderTrack}
                      isDefault={isDefault("sliderTrack")}
                      onReset={() => reset("sliderTrack")}
                    >
                      <NotchSlider
                        label={t.settings.sliderTrack}
                        value={s.sliderTrack}
                        options={SLIDER_TRACKS}
                        onChange={(sliderTrack) => save({ sliderTrack })}
                      />
                    </SettingRow>
                    {s.sliderStyle === "capsule" && (
                      <SettingRow
                        title={t.settings.sliderFollowCorners}
                        help={t.settings.sliderFollowCornersHelp}
                        isDefault={isDefault("sliderFollowCorners")}
                        onReset={() => reset("sliderFollowCorners")}
                      >
                        <Switch
                          label={t.settings.sliderFollowCorners}
                          checked={s.sliderFollowCorners}
                          onChange={(sliderFollowCorners) => save({ sliderFollowCorners })}
                        />
                      </SettingRow>
                    )}
                    <SettingRow
                      title={t.settings.sliderPressMorph}
                      help={t.settings.sliderPressMorphHelp}
                      isDefault={isDefault("sliderPressMorph")}
                      onReset={() => reset("sliderPressMorph")}
                    >
                      <Switch
                        label={t.settings.sliderPressMorph}
                        checked={s.sliderPressMorph}
                        onChange={(sliderPressMorph) => save({ sliderPressMorph })}
                      />
                    </SettingRow>
                  </SubSettings>
                }
              >
                <NotchSlider
                  label={t.settings.sliderStyle}
                  value={s.sliderStyle}
                  options={SLIDER_STYLES}
                  onChange={(sliderStyle) => save({ sliderStyle })}
                />
              </SettingRow>
              <SettingRow
                icon={Ellipsis}
                title={t.settings.textOverflow}
                help={t.settings.textOverflowHelp}
                isDefault={isDefault("textOverflow")}
                onReset={() => reset("textOverflow")}
              >
                <NotchSlider
                  label={t.settings.textOverflow}
                  value={s.textOverflow}
                  options={TEXT_OVERFLOWS}
                  onChange={(textOverflow) => save({ textOverflow })}
                />
              </SettingRow>
            </SettingsGroup>
          </>
        );
      case "main":
        return (
          <>
            <SettingsGroup label={t.settings.groups.titleBar}>
              <SettingRow
                icon={Heading}
                title={t.settings.showTitle}
                isDefault={isDefault("showTitle")}
                onReset={() => reset("showTitle")}
              >
                <Switch
                  label={t.settings.showTitle}
                  checked={s.showTitle}
                  onChange={(showTitle) => save({ showTitle })}
                />
              </SettingRow>
              <SettingRow
                icon={PanelTop}
                title={t.settings.titleButtons}
                isDefault={
                  isDefault("showSceneButton") &&
                  isDefault("showGroupButton") &&
                  isDefault("showPinButton") &&
                  isDefault("showSettingsButton")
                }
                onReset={() =>
                  defaults &&
                  save({
                    showSceneButton: defaults.showSceneButton,
                    showGroupButton: defaults.showGroupButton,
                    showPinButton: defaults.showPinButton,
                    showSettingsButton: defaults.showSettingsButton,
                  })
                }
              >
                <TitleBarButtons
                  scene={s.showSceneButton}
                  group={s.showGroupButton}
                  pin={s.showPinButton}
                  settings={s.showSettingsButton}
                  onChange={(patch) => {
                    // 隐藏后无法再取消定住，先恢复为自动隐藏。
                    if (patch.showPinButton === false) void commands.setPinMode("normal");
                    void save(patch);
                  }}
                />
              </SettingRow>
              <SettingRow
                icon={Hand}
                title={t.settings.panelDrag}
                help={t.settings.panelDragHelp}
                isDefault={isDefault("panelDrag")}
                onReset={() => reset("panelDrag")}
              >
                <NotchSlider
                  label={t.settings.panelDrag}
                  value={s.panelDrag}
                  options={PANEL_DRAGS}
                  onChange={(panelDrag) => save({ panelDrag })}
                />
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup label={t.common.masterVolume}>
              <SettingRow
                icon={LetterText}
                title={t.settings.showMasterTitle}
                help={t.settings.showMasterTitleHelp}
                isDefault={isDefault("showMasterTitle")}
                onReset={() => reset("showMasterTitle")}
              >
                <Switch
                  label={t.settings.showMasterTitle}
                  checked={s.showMasterTitle}
                  onChange={(showMasterTitle) => save({ showMasterTitle })}
                />
              </SettingRow>
              <SettingRow
                icon={ArrowDownToLine}
                title={t.settings.masterAtBottom}
                isDefault={isDefault("masterAtBottom")}
                onReset={() => reset("masterAtBottom")}
              >
                <Switch
                  label={t.settings.masterAtBottom}
                  checked={s.masterAtBottom}
                  onChange={(masterAtBottom) => save({ masterAtBottom })}
                />
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup label={t.settings.pages.apps}>
              <SettingRow
                icon={Tag}
                title={t.settings.appCard}
                description={t.settings.appCardDescription}
                isDefault={isDefault("showAppNames") && isDefault("showPlayingIcon") && isDefault("showAppInfo")}
                onReset={() =>
                  defaults &&
                  save({
                    showAppNames: defaults.showAppNames,
                    showPlayingIcon: defaults.showPlayingIcon,
                    showAppInfo: defaults.showAppInfo,
                  })
                }
                below={
                  <AppCardPreview
                    name={s.showAppNames}
                    playing={s.showPlayingIcon}
                    info={s.showAppInfo}
                    onChange={(patch) => void save(patch)}
                  />
                }
              />
              <SettingRow
                icon={ArrowUpDown}
                title={t.settings.appsReversed}
                help={t.settings.appsReversedHelp}
                isDefault={isDefault("appsReversed")}
                onReset={() => reset("appsReversed")}
              >
                <Switch
                  label={t.settings.appsReversed}
                  checked={s.appsReversed}
                  onChange={(appsReversed) => save({ appsReversed })}
                />
              </SettingRow>
            </SettingsGroup>
          </>
        );
      case "animation":
        return (
          <>
            <SettingsGroup label={t.settings.groups.popup}>
              <SettingRow
                icon={Move}
                title={t.settings.popupDirection}
                isDefault={isDefault("popupDirection")}
                onReset={() => reset("popupDirection")}
              >
                <Select
                  label={t.settings.popupDirection}
                  value={s.popupDirection}
                  options={POPUP_DIRECTIONS}
                  onChange={(popupDirection) => save({ popupDirection })}
                />
              </SettingRow>
              <SettingRow
                icon={Sparkles}
                title={t.settings.popupStyle}
                help={t.settings.popupStyleHelp}
                isDefault={isDefault("popupStyle")}
                onReset={() => reset("popupStyle")}
                sub={
                  s.popupStyle !== "none" && (
                    <SubSettings>
                      <SettingRow
                        title={t.settings.popupSpeed}
                        isDefault={isDefault("popupSpeed")}
                        onReset={() => reset("popupSpeed")}
                      >
                        <NotchSlider
                          label={t.settings.popupSpeed}
                          value={s.popupSpeed}
                          options={POPUP_SPEEDS}
                          onChange={(popupSpeed) => save({ popupSpeed })}
                        />
                      </SettingRow>
                    </SubSettings>
                  )
                }
              >
                <Select
                  label={t.settings.popupStyle}
                  value={s.popupStyle}
                  options={POPUP_STYLES}
                  onChange={(popupStyle) => save({ popupStyle })}
                />
              </SettingRow>
              <SettingRow
                icon={ShieldCheck}
                title={t.settings.popupGuard}
                help={t.settings.popupGuardHelp}
                isDefault={isDefault("popupGuard")}
                onReset={() => reset("popupGuard")}
              >
                <Switch
                  label={t.settings.popupGuard}
                  checked={s.popupGuard}
                  onChange={(popupGuard) => save({ popupGuard })}
                />
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.motionFps}>
              <SettingRow
                icon={MoveVertical}
                title={t.settings.bounce}
                help={t.settings.bounceHelp}
                isDefault={isDefault("bounce")}
                onReset={() => reset("bounce")}
              >
                <Switch
                  label={t.settings.bounce}
                  checked={s.bounce}
                  onChange={(bounce) => save({ bounce })}
                />
              </SettingRow>
              <SettingRow
                icon={WandSparkles}
                title={t.settings.motion}
                help={t.settings.motionHelp}
                isDefault={isDefault("motion")}
                onReset={() => reset("motion")}
              >
                <NotchSlider
                  label={t.settings.motion}
                  value={s.motion}
                  options={MOTIONS}
                  onChange={(motion) => save({ motion })}
                />
              </SettingRow>
              <SettingRow
                icon={Activity}
                title={t.settings.animationFps}
                help={
                  fmt(t.settings.animationFpsHelp, { min: MIN_FPS, max: MAX_FPS }) +
                  (refreshRate ? fmt(t.settings.animationFpsCurrent, { rate: refreshRate }) : "")
                }
                isDefault={isDefault("animationFps")}
                onReset={() => reset("animationFps")}
                below={
                  <PresetSlider
                    label={t.settings.animationFpsLabel}
                    value={s.animationFps}
                    presets={FPS_PRESETS}
                    onChange={(animationFps) => save({ animationFps })}
                  />
                }
              >
                <span className="flex items-center gap-1.5">
                  {s.animationFps === null && (
                    <span className="text-xs text-muted-foreground">{t.settings.followScreen}</span>
                  )}
                  <NumberInput
                    label={t.settings.animationFpsLabel}
                    value={s.animationFps}
                    min={MIN_FPS}
                    max={MAX_FPS}
                    step={1}
                    optional
                    placeholder={refreshRate ? String(refreshRate) : t.settings.auto}
                    onCommit={(animationFps) => save({ animationFps })}
                  />
                  {t.common.frames}
                </span>
              </SettingRow>
            </SettingsGroup>
          </>
        );
      case "outputs":
        return <OutputSettings />;
      case "apps": {
        return (
          <>
            <AppsSettings />
            <SettingsGroup>
              <SettingRow
                icon={History}
                title={t.settings.recordAppHistory}
                description={t.settings.recordAppHistoryDescription}
                isDefault={isDefault("recordAppHistory")}
                onReset={() => reset("recordAppHistory")}
              >
                <Switch
                  label={t.settings.recordAppHistory}
                  checked={s.recordAppHistory}
                  onChange={(recordAppHistory) => save({ recordAppHistory })}
                />
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup label={t.main.scenes}>
              <SettingsCard>
                {s.scenes.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t.settings.scenesEmpty}</p>
                ) : (
                  <SavedAppList
                    apps={s.scenes.map((scene) => ({
                      appId: scene.id,
                      name: fmt(t.settings.sceneSummary, { name: scene.name, count: scene.apps.length }),
                    }))}
                    actionLabel={t.common.delete}
                    onAction={(sceneId) => void deleteScene(sceneId)}
                  />
                )}
              </SettingsCard>
            </SettingsGroup>
          </>
        );
      }
      case "amp":
        return <AmpSettings />;
      case "tray":
        return (
          <>
            <SettingsGroup label={t.settings.groups.trayIcon}>
              <SettingRow
                icon={Shapes}
                title={t.settings.trayStyle}
                isDefault={isDefault("trayStyle")}
                onReset={() => reset("trayStyle")}
              >
                <Select
                  label={t.settings.trayStyleLabel}
                  value={s.trayStyle}
                  options={TRAY_STYLES}
                  onChange={(trayStyle) => save({ trayStyle })}
                />
              </SettingRow>
              <TrayColorSetting
                value={s.trayColor}
                isDefault={isDefault("trayColor")}
                onReset={() => reset("trayColor")}
                onChange={(trayColor) => save({ trayColor })}
                onPreview={(trayColor) => preview({ trayColor })}
              />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.wheel}>
              <SettingRow
                icon={Mouse}
                title={t.settings.taskbarWheel}
                help={t.settings.taskbarWheelHelp}
                isDefault={isDefault("taskbarWheel")}
                onReset={() => reset("taskbarWheel")}
              >
                <Switch
                  label={t.settings.taskbarWheel}
                  checked={s.taskbarWheel}
                  onChange={(taskbarWheel) => save({ taskbarWheel })}
                />
              </SettingRow>
              <SettingRow
                icon={SlidersVertical}
                title={t.settings.wheelStep}
                help={fmt(t.settings.wheelStepHelp, { min: MIN_WHEEL_STEP, max: MAX_WHEEL_STEP })}
                isDefault={isDefault("wheelStep")}
                onReset={() => reset("wheelStep")}
                below={
                  <PresetSlider
                    label={t.settings.wheelStepLabel}
                    value={s.wheelStep}
                    presets={WHEEL_STEP_PRESETS}
                    onChange={(wheelStep) => wheelStep !== null && save({ wheelStep })}
                  />
                }
              >
                <span className="flex items-center gap-1.5">
                  <NumberInput
                    label={t.settings.wheelStepLabel}
                    value={s.wheelStep}
                    min={MIN_WHEEL_STEP}
                    max={MAX_WHEEL_STEP}
                    step={1}
                    onCommit={(wheelStep) => wheelStep !== null && save({ wheelStep })}
                  />
                  %
                </span>
              </SettingRow>
              <SettingRow
                icon={Monitor}
                title={t.settings.wheelOsd}
                help={t.settings.wheelOsdHelp}
                isDefault={isDefault("wheelOsd")}
                onReset={() => reset("wheelOsd")}
              >
                <Switch
                  label={t.settings.wheelOsd}
                  checked={s.wheelOsd}
                  onChange={(wheelOsd) => save({ wheelOsd })}
                />
              </SettingRow>
              <SettingRow
                icon={Bell}
                title={t.settings.wheelFeedback}
                isDefault={isDefault("wheelFeedback")}
                onReset={() => reset("wheelFeedback")}
                sub={
                  s.wheelFeedback && (
                    <SubSettings>
                      <SettingRow
                        title={t.settings.quietWhenPlaying}
                        help={t.settings.quietWhenPlayingHelp}
                        isDefault={isDefault("wheelFeedbackQuietWhenPlaying")}
                        onReset={() => reset("wheelFeedbackQuietWhenPlaying")}
                      >
                        <Switch
                          label={t.settings.quietWhenPlayingLabel}
                          checked={s.wheelFeedbackQuietWhenPlaying}
                          onChange={(wheelFeedbackQuietWhenPlaying) =>
                            save({ wheelFeedbackQuietWhenPlaying })
                          }
                        />
                      </SettingRow>
                    </SubSettings>
                  )
                }
              >
                <Switch
                  label={t.settings.wheelFeedback}
                  checked={s.wheelFeedback}
                  onChange={(wheelFeedback) => save({ wheelFeedback })}
                />
              </SettingRow>
            </SettingsGroup>
          </>
        );
      case "shortcuts":
        return (
          <>
            <SettingsGroup>
              <ShortcutSettings />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.wheelModifier}>
              <WheelModifierSettings />
            </SettingsGroup>
          </>
        );
      case "advanced":
        return (
          <>
            <SettingsGroup label={t.settings.groups.performance}>
              <SettingRow
                icon={MemoryStick}
                title={t.settings.windowPolicy}
                description={<ModesDescription current={s.windowPolicy} />}
                isDefault={isDefault("windowPolicy")}
                onReset={() => reset("windowPolicy")}
                sub={
                  s.windowPolicy !== "resident" && (
                    <SubSettings>
                      {s.windowPolicy === "smart" && (
                        <SettingRow
                          title={t.settings.releaseSeconds}
                          help={fmt(t.settings.releaseSecondsHelp, { min: MIN_SECONDS, max: MAX_SECONDS })}
                          isDefault={isDefault("smartReleaseSeconds")}
                          onReset={() => reset("smartReleaseSeconds")}
                          below={
                            <PresetSlider
                              label={t.settings.releaseSecondsLabel}
                              value={s.smartReleaseSeconds}
                              presets={SECONDS_PRESETS}
                              onChange={(seconds) =>
                                seconds !== null && save({ smartReleaseSeconds: seconds })
                              }
                            />
                          }
                        >
                          <span className="flex items-center gap-1.5">
                            <NumberInput
                              label={t.settings.releaseSecondsLabel}
                              value={s.smartReleaseSeconds}
                              min={MIN_SECONDS}
                              max={MAX_SECONDS}
                              step={10}
                              onCommit={(seconds) =>
                                seconds !== null && save({ smartReleaseSeconds: seconds })
                              }
                            />
                            {t.common.seconds}
                          </span>
                        </SettingRow>
                      )}
                      <SettingRow
                        title={t.settings.prewarm}
                        help={t.settings.prewarmHelp}
                        isDefault={isDefault("prewarmOnHover")}
                        onReset={() => reset("prewarmOnHover")}
                      >
                        <Switch
                          label={t.settings.prewarm}
                          checked={s.prewarmOnHover}
                          onChange={(prewarmOnHover) => save({ prewarmOnHover })}
                        />
                      </SettingRow>
                      {s.prewarmOnHover && (
                        <SettingRow
                          title={t.settings.prewarmDelay}
                          help={fmt(t.settings.prewarmDelayHelp, { max: MAX_PREWARM_DELAY })}
                          isDefault={isDefault("prewarmDelayMs")}
                          onReset={() => reset("prewarmDelayMs")}
                        >
                          <span className="flex items-center gap-1.5">
                            <NumberInput
                              label={t.settings.prewarmDelayLabel}
                              value={s.prewarmDelayMs}
                              min={0}
                              max={MAX_PREWARM_DELAY}
                              step={100}
                              onCommit={(ms) => ms !== null && save({ prewarmDelayMs: ms })}
                            />
                            {t.common.milliseconds}
                          </span>
                        </SettingRow>
                      )}
                    </SubSettings>
                  )
                }
              >
                <Select
                  label={t.settings.windowPolicy}
                  value={s.windowPolicy}
                  options={MODES}
                  onChange={(windowPolicy) => save({ windowPolicy })}
                />
              </SettingRow>
              <SettingRow
                icon={Cpu}
                title={t.settings.hardwareAcceleration}
                help={t.settings.hardwareAccelerationHelp}
                isDefault={isDefault("hardwareAcceleration")}
                onReset={() => {
                  setRestartNeeded(true);
                  reset("hardwareAcceleration");
                }}
              >
                {restartNeeded && <span className="text-xs text-muted-foreground">{t.settings.restartNeeded}</span>}
                <Switch
                  label={t.settings.hardwareAcceleration}
                  checked={s.hardwareAcceleration}
                  onChange={(hardwareAcceleration) => {
                    setRestartNeeded(true);
                    save({ hardwareAcceleration });
                  }}
                />
              </SettingRow>
            </SettingsGroup>
            <DebugSettings>
              <SettingRow
                icon={Hourglass}
                title={t.settings.loadTimeout}
                help={fmt(t.settings.loadTimeoutHelp, { min: MIN_LOAD_TIMEOUT, max: MAX_LOAD_TIMEOUT })}
                isDefault={isDefault("loadTimeoutSeconds")}
                onReset={() => reset("loadTimeoutSeconds")}
              >
                <span className="flex items-center gap-1.5">
                  <NumberInput
                    label={t.settings.loadTimeoutLabel}
                    value={s.loadTimeoutSeconds}
                    min={MIN_LOAD_TIMEOUT}
                    max={MAX_LOAD_TIMEOUT}
                    step={1}
                    onCommit={(seconds) => seconds !== null && save({ loadTimeoutSeconds: seconds })}
                  />
                  {t.common.seconds}
                </span>
              </SettingRow>
            </DebugSettings>
          </>
        );
      case "about":
        return <AboutPage onQuickStart={onQuickStart} />;
    }
  };

  return (
    <div className="relative flex h-full flex-col">
      {/* 按住标题栏空白处可以拖动窗口（子元素要各自标上才算）。 */}
      <header
        data-tauri-drag-region
        className="flex shrink-0 items-center justify-between gap-1 pt-3 pr-2 pb-1 pl-4"
      >
        <h1 data-tauri-drag-region className="text-sm font-semibold">
          {t.common.settings}
        </h1>
        {/* 不在 Tab 顺序里：打开设置后第一次 Tab 就到左侧导航；键盘用 Esc 关闭。 */}
        <IconButton label={t.common.closeSettings} onClick={onClose} tabIndex={-1}>
          <X size={16} />
        </IconButton>
      </header>
      {/* minmax(0, 1fr)：右侧内容不会被过长的文字（如设备名）撑宽，超出时在行内截断。 */}
      <div className="grid min-h-0 flex-1 grid-cols-[9.25rem_minmax(0,1fr)]">
        <nav
          ref={navRef}
          role="tablist"
          aria-label={t.settings.nav}
          aria-orientation="vertical"
          className="flex flex-col gap-0.5 px-2 pt-1 pb-3"
        >
          {PAGES.map((item) => {
            const selected = item.key === page;
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={selected}
                // Tab 顺序里只有选中的一项，Tab 直接进入右侧页面；↑ / ↓ 在页面之间移动焦点，
                // Enter / 空格打开页面并进入它的第一项（见 src/lib/keyboard-nav.ts）。
                tabIndex={selected ? 0 : -1}
                data-nav="page"
                data-nav-focus
                aria-controls="settings-panel"
                onClick={(e) => {
                  if (e.detail !== 0) return setPage(item.key);
                  if (selected) {
                    if (panelRef.current) focusFirstCard(panelRef.current);
                    return;
                  }
                  focusPanel.current = true;
                  setPage(item.key);
                }}
                className={cn(
                  "relative isolate flex h-8.5 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  selected ? "bg-accent font-semibold" : "hover:bg-accent/60",
                )}
              >
                <Ripple />
                {/* 选中项左侧的强调色竖条，与 Win11 设置一致。 */}
                {selected && (
                  <span
                    aria-hidden
                    className="absolute top-2.5 bottom-2.5 left-0 w-0.75 rounded-full bg-primary"
                  />
                )}
                <Icon
                  size={16}
                  aria-hidden
                  className={cn("shrink-0", selected ? "text-primary" : "text-muted-foreground")}
                />
                <OverflowText>{item.label}</OverflowText>
                {item.key === "about" && updateNotice && (
                  <span className="ml-auto shrink-0 rounded-full bg-primary px-1.5 text-2xs leading-4 font-normal text-primary-foreground">
                    {t.about.updateBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div ref={contentRef} className="flex min-h-0 min-w-0 flex-col border-l border-border">
          {/* 放不下时右侧的按钮整体换到下一行，标题不被截断。 */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 pt-1 pr-3 pb-1 pl-4">
            <h2 className="shrink-0 text-lg font-semibold">{current.label}</h2>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {page === "outputs" && <SystemSoundLinks />}
              {pageDefaults && (
                <ResetPageButton
                  page={current.label}
                  changed={pageChanged}
                  onClick={() => setConfirmingReset(true)}
                />
              )}
            </span>
          </div>
          {/* 以页面为 key：切换时滚动位置回到顶部，并播放淡入动画。 */}
          <div
            key={page}
            ref={panelRef}
            id="settings-panel"
            role="tabpanel"
            aria-label={current.label}
            onWheel={onPageWheel}
            className="scroll-area min-h-0 flex-1 overflow-y-auto motion-safe:animate-page-in"
          >
            <div
              ref={pageRef}
              className={cn("flex min-w-0 flex-col pr-2 pb-4 pl-3", STRETCH_Y_CLASS)}
            >
              {settings && content(settings)}
              {error && <p className="mt-2 px-1 text-xs text-destructive">{error}</p>}
            </div>
          </div>
        </div>
      </div>
      <UndoToast />
      {confirmingReset && pageDefaults && (
        <ConfirmDialog
          title={fmt(t.settings.resetPageTitle, { page: current.label })}
          confirmLabel={t.settings.resetPage}
          cancelLabel={t.common.cancel}
          onConfirm={resetPage}
          onCancel={() => setConfirmingReset(false)}
        >
          <p>{t.settings.resetPageBody}</p>
          {pageDefaults.note && <p>{pageDefaults.note}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
