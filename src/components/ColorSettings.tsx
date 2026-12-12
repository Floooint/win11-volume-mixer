import { Paintbrush, Palette } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isEntered, returnToCard } from "@/lib/keyboard-nav";
import { ColorPicker, CustomSwatch } from "@/components/ColorPicker";
import { Tooltip } from "@/components/Tooltip";
import { SettingRow } from "@/components/SettingControls";
import { ACCENT_PRESETS, isCustomAccent, useSystemAccent } from "@/lib/accent";
import { cn } from "@/lib/utils";
import { t } from "@/lib/strings";
import { reducedMotion } from "@/lib/motion";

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
