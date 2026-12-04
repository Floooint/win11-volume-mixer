import * as SelectPrimitive from "@radix-ui/react-select";
import * as SliderPrimitive from "@radix-ui/react-slider";
import { Check, ChevronDown, type LucideIcon, X } from "lucide-react";
import {
  createContext,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { commands } from "@/bindings";
import { RotateCcw } from "@/components/animate-ui/icons/rotate-ccw";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { rich } from "@/components/RichText";
import { Ripple } from "@/components/Ripple";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { ignoreNonPrimary } from "@/components/VolumeSlider";
import { STRETCH_CLASS, useElasticEdge } from "@/lib/elastic";
import { useSliderSpring } from "@/lib/slider-spring";
import { plain } from "@/lib/rich-text";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { reducedMotion } from "@/lib/motion";

/** 标题右上角的问号，悬停或聚焦时显示说明。 */
function Help({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children} hoverable>
      <button
        type="button"
        aria-label={fmt(t.controls.helpLabel, { label })}
        // ↑ / ↓ 移到这一项时焦点放在控件上，不放在问号上（见 src/lib/keyboard-nav.ts）。
        data-nav-skip
        className={cn(
          // 上标样式的问号，颜色较浅，不抢标题的注意力；悬停时加深。
          "-mt-1 inline-flex size-3.5 items-center justify-center rounded-sm",
          "text-11 leading-none font-semibold text-muted-foreground/50",
          "transition-colors hover:text-muted-foreground",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        ?
      </button>
    </Tooltip>
  );
}

/** 在子设置（`SubSettings`）中：行不单独成卡片，缩进到与父项标题对齐。 */
const NestedContext = createContext(false);

/** 卡片左内边距 14px + 图标 18px + 间距 14px：子设置和标题下方的内容与标题文字对齐。 */
const TEXT_INDENT = "pl-[2.875rem]";

/**
 * 一项设置，样式与 Win11 设置一致：一张卡片，左侧图标，标题和说明，右侧控件。
 * 值不是默认值时，控件左侧出现“恢复默认”按钮。
 * `description` 直接显示在标题下方（需要一眼看到的说明），`help` 收在问号里（复杂或少用的说明）。
 * `below` 放在标题行下方，如滑块、色块。`sub` 为依赖这一项的子设置（`SubSettings`），
 * 在卡片下半部分显示，有内容时自动展开、为空时自动折叠（带高度动画），不能手动折叠。
 */
export function SettingRow({
  icon: Icon,
  title,
  description,
  help,
  isDefault = true,
  onReset,
  resetAsClear = false,
  disabled,
  children,
  below,
  sub,
  subOpen,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  help?: ReactNode;
  isDefault?: boolean;
  onReset?: () => void;
  /** 默认值就是“未设置”（如快捷键）：“恢复默认”按钮显示为叉叉，读作“清除”。 */
  resetAsClear?: boolean;
  /** 依赖的设置没开启：控件置灰不可用，标题下方显示原因（不直接隐藏，免得找不到这一项）。 */
  disabled?: string;
  children?: ReactNode;
  below?: ReactNode;
  sub?: ReactNode;
  /** 子设置跟随这个值展开 / 折叠（如开关开启时展开、关闭时折叠）。不传时跟随 `sub` 是否为空。 */
  subOpen?: boolean;
}) {
  const nested = useContext(NestedContext);
  const head = (
    <div
      className={cn(
        "flex items-center gap-3.5 pr-3.5",
        nested ? cn("min-h-12 py-1.5", TEXT_INDENT) : "min-h-16 py-2.5 pl-3.5",
      )}
    >
      {!nested && Icon && (
        <Icon size={18} aria-hidden className={cn("shrink-0", disabled && "text-muted-foreground")} />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("flex items-start gap-0.5", disabled && "text-muted-foreground")}>
          <OverflowText>{rich(title)}</OverflowText>
          {help && <Help label={plain(title)}>{rich(help)}</Help>}
        </span>
        {description && (
          <span className="text-xs leading-relaxed text-muted-foreground">{rich(description)}</span>
        )}
        {disabled && <span className="text-xs text-muted-foreground">{disabled}</span>}
      </span>
      <span
        aria-disabled={!!disabled}
        className={cn("flex shrink-0 items-center gap-1", disabled && "pointer-events-none opacity-40")}
      >
        {onReset &&
          (isDefault ? (
            // 是默认值时也留出按钮的位置：按钮出现时标题不被挤得换行，控件也不左右跳。
            <span aria-hidden className="size-7 shrink-0" />
          ) : (
            <IconButton
              label={fmt(resetAsClear ? t.controls.clearLabel : t.controls.resetLabel, { title: plain(title) })}
              onClick={onReset}
              data-nav-skip
              className="size-7"
            >
              {resetAsClear ? <X size={14} /> : <RotateCcw size={14} />}
            </IconButton>
          ))}
        {children}
      </span>
    </div>
  );
  const belowContent = below && (
    <div className={cn("pr-3.5 pb-3", nested || Icon ? TEXT_INDENT : "pl-3.5")}>{below}</div>
  );
  // ↑ / ↓ 在设置项之间移动焦点（见 src/lib/keyboard-nav.ts）；子设置各算一项。
  if (nested) {
    return (
      <div data-nav="setting">
        {head}
        {belowContent}
      </div>
    );
  }
  return (
    <div data-nav="setting" className="rounded-lg border border-border bg-card">
      {head}
      {belowContent}
      {/* 设置窗口高度固定，展开时只是内容变高，不调整窗口。折叠动画期间保留最后一次渲染的内容。 */}
      <Expand open={subOpen ?? !!sub} fitWindow={false}>
        <div className="border-t border-border">{sub}</div>
      </Expand>
    </div>
  );
}

/** `KeyboardEvent.code` 中支持的按键，转换为快捷键中的名称（与后端 `shortcuts.rs` 一致）。 */
function keyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const numpad = /^Numpad(\d)$/.exec(code);
  if (numpad) return `Num${numpad[1]}`;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  const named: Record<string, string> = {
    Space: "Space",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    PageUp: "PageUp",
    PageDown: "PageDown",
    Home: "Home",
    End: "End",
    Insert: "Insert",
    Delete: "Delete",
    // 音量快捷键常用：主键盘的 = / -，小键盘的 + / -。
    Equal: "=",
    Minus: "-",
    NumpadAdd: "NumAdd",
    NumpadSubtract: "NumSub",
  };
  return named[code] ?? null;
}

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "OS"]);

/**
 * 快捷键录入：点击后直接按下组合键。Esc 取消，Backspace / Delete 清除。
 * 录入期间暂停全局快捷键，否则按下已注册的组合时这里收不到按键。
 * 普通按键须配合 Ctrl、Alt 或 Win（只配 Shift 会挡住打字），F1–F24 可以单独使用。
 */
export function ShortcutInput({
  value,
  label,
  onChange,
}: {
  value: string | null;
  label: string;
  /** 录入完成，`null` 为清除。返回错误时显示在下方并继续录入。 */
  onChange: (shortcut: string | null) => string | null;
}) {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const setPaused = (paused: boolean) => void commands.pauseShortcuts(paused);
  // 录入中切换页面或窗口被释放时恢复快捷键。
  useEffect(() => {
    if (!recording) return;
    setPaused(true);
    return () => setPaused(false);
  }, [recording]);

  const stop = () => {
    setRecording(false);
    setHint(null);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (MODIFIER_KEYS.has(e.key)) return;
    const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
    if (plain && e.key === "Escape") return stop();
    if (plain && (e.key === "Backspace" || e.key === "Delete")) {
      onChange(null);
      return stop();
    }
    const key = keyName(e.code);
    if (!key) return setHint(t.controls.shortcutUnsupported);
    const functionKey = /^F\d+$/.test(key);
    if (!functionKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      return setHint(t.controls.shortcutNeedModifier);
    }
    const shortcut = [
      e.ctrlKey && "Ctrl",
      e.altKey && "Alt",
      e.shiftKey && "Shift",
      e.metaKey && "Win",
      key,
    ]
      .filter(Boolean)
      .join("+");
    const error = onChange(shortcut);
    if (error) return setHint(error);
    stop();
  };

  return (
    <span className="flex flex-col items-end">
      <button
        type="button"
        aria-label={fmt(t.controls.shortcutLabel, {
          label,
          value: value ?? t.common.notSet,
          state: recording ? t.controls.shortcutRecording : t.controls.shortcutClickToChange,
        })}
        onClick={() => (recording ? stop() : setRecording(true))}
        onKeyDown={onKeyDown}
        // 录入时方向键是要录的键，不移动焦点（见 src/lib/keyboard-nav.ts）。
        data-recording={recording || undefined}
        onBlur={stop}
        className={cn(
          "relative isolate inline-flex h-8 min-w-28 items-center justify-center gap-1 rounded-md border px-2 whitespace-nowrap",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          recording
            ? "border-primary bg-primary/10 text-primary"
            : "border-input bg-background hover:bg-accent/60",
        )}
      >
        <Ripple />
        {recording ? (
          <span className="text-xs">{t.controls.shortcutPress}</span>
        ) : value ? (
          value.split("+").map((part) => (
            <kbd
              key={part}
              className="rounded border border-border bg-muted px-1 font-sans text-11 leading-4"
            >
              {part}
            </kbd>
          ))
        ) : (
          <span className="text-xs text-muted-foreground">{t.common.notSet}</span>
        )}
      </button>
      {recording && (
        <span className="mt-0.5 text-11 text-muted-foreground">
          {hint ?? t.controls.shortcutKeys}
        </span>
      )}
    </span>
  );
}

/** 设置页中的一组设置：可选的小标题，下面每项一张卡片（`SettingRow` 或 `SettingsCard`）。 */
export function SettingsGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      {label && <h3 className="px-1 pt-4 pb-1.5 text-xs font-semibold">{label}</h3>}
      <div className={cn("flex flex-col gap-0.75", !label && "mt-1.5")}>{children}</div>
    </section>
  );
}

/** 不是单项设置的内容（如应用列表、设备列表）用的卡片，样式与 `SettingRow` 一致。 */
export function SettingsCard({ children }: { children: ReactNode }) {
  return <div className="min-w-0 rounded-lg border border-border bg-card px-3.5 py-2">{children}</div>;
}

/**
 * 依赖上一项的子设置，放在它的 `sub` 中：在同一张卡片里，行之间用细线分隔，缩进到与标题对齐。
 * `disabled` 时整组置灰、不可操作，并在上方说明原因（只说一次，不在每一行重复）。
 */
export function SubSettings({ children, disabled }: { children: ReactNode; disabled?: string }) {
  return (
    <NestedContext.Provider value={true}>
      {disabled && (
        <p className={cn("pt-2 pr-3.5 text-xs text-muted-foreground", TEXT_INDENT)}>{disabled}</p>
      )}
      <div
        inert={!!disabled}
        className={cn("flex flex-col divide-y divide-border/60", disabled && "opacity-40")}
      >
        {children}
      </div>
    </NestedContext.Provider>
  );
}

// 墨滴开关几何：40×20 轨道，14px 滑块，关/开时滑块中心分别在 x=10 / x=30。
const INK_OFF = "circle(0px at 10px 50%)";
const INK_ON = "circle(40px at 30px 50%)";
const EASE_OUT = "cubic-bezier(.16, 1, .3, 1)";

/** 墨滴开关：打开时墨水从滑块处晕开并溅出墨点，关闭时收回。 */
export function Switch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  const fill = useRef<HTMLSpanElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const drops = useRef<(HTMLElement | null)[]>([]);
  const running = useRef<Animation[]>([]);

  const toggle = () => {
    const next = !checked;
    onChange(next);
    running.current.forEach((a) => a.cancel());
    running.current = [];
    if (reducedMotion()) return;
    const play = (el: Element | null, frames: Keyframe[], opts: KeyframeAnimationOptions) => {
      if (el) running.current.push(el.animate(frames, opts));
    };
    play(
      knob.current,
      [{ scale: "1 1" }, { scale: "1.12 .92", offset: 0.4 }, { scale: "1 1" }],
      { duration: 360, easing: "ease-out" },
    );
    if (next) {
      play(
        fill.current,
        [{ clipPath: INK_OFF }, { clipPath: "circle(7px at 10px 50%)", offset: 0.18 }, { clipPath: "circle(40px at 10px 50%)" }],
        { duration: 640, easing: "cubic-bezier(.2,.75,.25,1)" },
      );
      drops.current.forEach((el, i) => {
        const a = ((-60 + i * 60) * Math.PI) / 180;
        const x = Math.cos(a) * (10 + i * 2);
        const y = Math.sin(a) * 6;
        play(
          el,
          [
            { opacity: 1, transform: "translate(0, 0) scale(1)" },
            { opacity: 1, transform: `translate(${x}px, ${y}px) scale(.9)`, offset: 0.55 },
            { opacity: 0, transform: `translate(${x * 1.25}px, ${y * 1.25}px) scale(0)` },
          ],
          { duration: 460, delay: 40 + i * 30, easing: "cubic-bezier(.2,.8,.3,1)" },
        );
      });
    } else {
      play(
        fill.current,
        [{ clipPath: INK_ON }, { clipPath: "circle(9px at 30px 50%)", offset: 0.7 }, { clipPath: INK_OFF }],
        { duration: 460, easing: "cubic-bezier(.5,0,.3,1)" },
      );
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={plain(label)}
      onClick={toggle}
      className={cn(
        "group relative isolate h-5 w-10 shrink-0 overflow-hidden rounded-full bg-muted-foreground/30",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}
    >
      <span
        ref={fill}
        aria-hidden
        className="absolute inset-0 bg-primary"
        style={{ clipPath: checked ? INK_ON : INK_OFF }}
      />
      {[0, 1, 2].map((i) => (
        <i
          key={i}
          ref={(el) => {
            drops.current[i] = el;
          }}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 -m-0.75 size-1.5 rounded-full bg-primary opacity-0"
        />
      ))}
      <span
        ref={knob}
        aria-hidden
        className="absolute top-0.75 left-0.75 size-3.5 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)] group-hover:shadow-[0_1px_3px_rgb(0_0_0/0.3),0_0_0_3px_color-mix(in_oklab,var(--primary)_25%,transparent)]"
        style={{ translate: checked ? "20px 0" : "0 0", transition: `translate 360ms ${EASE_OUT}` }}
      />
    </button>
  );
}

/**
 * 整数输入框。输入过程中允许临时的非法值，失焦或回车时再修正到范围内并保存。
 * `optional` 时允许清空：清空表示使用默认值（`placeholder` 显示默认值）。
 * 没在输入时数字用 RollingNumber 显示，拖动旁边的滑块时和主面板的音量数字一样滚动。
 */
export function NumberInput({
  value,
  min,
  max,
  step,
  label,
  placeholder,
  optional = false,
  onCommit,
}: {
  value: number | null;
  min: number;
  max: number;
  step: number;
  label: string;
  placeholder?: string;
  optional?: boolean;
  onCommit: (value: number | null) => void;
}) {
  const text = (v: number | null) => (v === null ? "" : String(v));
  const [draft, setDraft] = useState(text(value));
  useEffect(() => setDraft(text(value)), [value]);
  const [focused, setFocused] = useState(false);
  // Esc 后让输入框失焦，此标记让失焦时恢复原值、不保存。
  const cancelled = useRef(false);
  const rolling = !focused && draft !== "";

  // 输入时滚轮按 `step` 增减（代替去掉的上下箭头），松手确认仍靠回车或失焦；未聚焦时滚轮照常滚动页面。
  // React 的 onWheel 是被动监听，无法阻止页面滚动，所以直接挂原生监听。
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (document.activeElement !== el || e.deltaY === 0) return;
      e.preventDefault();
      setDraft((d) => {
        const current = d.trim() === "" ? (value ?? min) : Number(d);
        const base = Number.isFinite(current) ? current : (value ?? min);
        return String(Math.min(max, Math.max(min, Math.round(base) + (e.deltaY < 0 ? step : -step))));
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [value, min, max, step]);

  const commit = () => {
    let next: number | null;
    if (draft.trim() === "") {
      // 清空：可选项表示“不设置”，否则恢复原值（`Number("")` 为 0，会被当成最小值）。
      next = optional ? null : value;
    } else {
      const parsed = Number(draft);
      next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : value;
    }
    setDraft(text(next));
    if (next !== value) onCommit(next);
  };

  return (
    <span className="relative inline-flex">
      <input
        type="number"
        inputMode="numeric"
        aria-label={plain(label)}
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          if (cancelled.current) {
            cancelled.current = false;
            setDraft(text(value));
          } else {
            commit();
          }
        }}
        ref={input}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            // 只取消编辑，不让外层（如设置窗口）把 Esc 当作关闭。
            e.stopPropagation();
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
        // 平时不显示边框和底色，看起来是普通数字；悬停时提示可编辑，获得焦点后才是完整的输入框。
        className={cn(
          "w-20 rounded-md border border-transparent bg-transparent px-2 py-1 text-right text-foreground placeholder:text-muted-foreground",
          "transition-colors hover:border-input focus:border-input focus:bg-background",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          // 滚动数字盖在上面时隐藏输入框自己的文字，位置与之对齐（同样的边框和右内边距）。
          rolling && "text-transparent",
          // 去掉右侧的上下箭头。
          "[appearance:textfield] [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
        )}
      />
      {rolling && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 flex items-center border border-transparent px-2 text-foreground"
        >
          <RollingNumber value={Number(draft)} />
        </span>
      )}
    </span>
  );
}

/** `icon` 显示在下拉列表中选项文字的前面（按钮上只显示文字）。 */
export type SelectOption<T extends string> = { value: T; label: string; icon?: LucideIcon };

/** 下拉选择。展开的列表与按钮同宽。 */
export function Select<T extends string>({
  value,
  options,
  label,
  onChange,
}: {
  value: T;
  options: SelectOption<T>[];
  label: string;
  onChange: (value: T) => void;
}) {
  const current = options.find((option) => option.value === value);
  const CurrentIcon = current?.icon;
  return (
    <SelectPrimitive.Root value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectPrimitive.Trigger
        aria-label={plain(label)}
        className={cn(
          "relative isolate inline-flex h-8 min-w-48 shrink-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 whitespace-nowrap",
          "transition-colors hover:bg-accent/60",
          // 焦点环画在按钮内侧。画在外侧时，按钮宽度随文字而定、右下边落在非整数像素上，
          // 失焦后右侧和下侧会残留一条细线没有擦掉（125% 等缩放下）。
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
        )}
      >
        <Ripple />
        {/* 按钮上也显示选中项的图标（Radix 默认只复制文字）。 */}
        <SelectPrimitive.Value>
          <span className="flex items-center gap-2">
            {CurrentIcon && (
              <CurrentIcon size={15} aria-hidden className="shrink-0 text-muted-foreground" />
            )}
            {current?.label}
          </span>
        </SelectPrimitive.Value>
        <SelectPrimitive.Icon>
          <ChevronDown size={14} className="text-muted-foreground" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            "z-50 min-w-(--radix-select-trigger-width) rounded-lg border border-border bg-popover p-1",
            "text-popover-foreground shadow-lg animate-pop-in",
          )}
        >
          <SelectPrimitive.Viewport>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                className={cn(
                  "relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-7 pl-2 outline-none select-none",
                  "data-highlighted:bg-accent",
                )}
              >
                {option.icon && (
                  <option.icon size={15} aria-hidden className="shrink-0 text-muted-foreground" />
                )}
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                {/* 勾选标记在右侧，选项前面留给图标。 */}
                <SelectPrimitive.ItemIndicator className="absolute right-2 flex">
                  <Check size={14} className="text-primary" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

/** 档位滑块的回弹曲线：滑块略微越过档位再落定。 */
export const NOTCH_SPRING = "cubic-bezier(0.3, 1.45, 0.5, 1)";

/**
 * 原生 range 的弹性边界事件。浏览器拖动时自己捕获指针，拖出控件也会收到移动和松开；
 * 不再另外调用 setPointerCapture，以免抢走它的捕获。`inset` 见 `useElasticEdge` 的 `move`。
 */
function nativeRangeEdge(
  edge: ReturnType<typeof useElasticEdge>,
  inset: number,
  atMin: boolean,
  atMax: boolean,
) {
  return {
    onPointerDown: (e: PointerEvent) => e.button === 0 && edge.press(e),
    onPointerMove: (e: PointerEvent) => edge.move(e, inset),
    onPointerUp: edge.release,
    onPointerCancel: edge.release,
    onKeyDown: (e: KeyboardEvent) => edge.keyDown(e, atMin, atMax),
  };
}

/**
 * 档位滑块：几个有先后顺序的选项（如慢 / 正常 / 快）排成一条，强调色的滑块吸附在选中的档位上。
 * 可点击、拖动或用方向键切换；用透明的原生 range 输入接收操作，键盘和读屏由浏览器处理。
 */
export function NotchSlider<T extends string>({
  value,
  options,
  label,
  onChange,
}: {
  value: T;
  options: SelectOption<T>[];
  label: string;
  onChange: (value: T) => void;
}) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const width = 100 / options.length;
  const last = options.length - 1;
  const box = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const edge = useElasticEdge(box);
  // 原生拖柄设为一档宽：原生 range 每档的中心才落在格子中心，档位分界和格子边线重合，点哪格就是哪格。
  useLayoutEffect(() => {
    const el = input.current!;
    const observer = new ResizeObserver(() =>
      el.style.setProperty("--notch-thumb", `${el.clientWidth / options.length}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [options.length]);
  return (
    <span
      ref={box}
      className={cn(
        "group relative inline-grid h-8 shrink-0 auto-cols-fr grid-flow-col rounded-md border border-input bg-background p-0.5 has-focus-visible:ring-2 has-focus-visible:ring-ring",
        // 到头后还往外拖或按方向键时整个控件往外带一下，见 src/lib/elastic.ts。
        STRETCH_CLASS,
      )}
    >
      <span
        aria-hidden
        style={{
          left: `calc(${index * width}% + 2px)`,
          width: `calc(${width}% - 4px)`,
          transitionTimingFunction: NOTCH_SPRING,
        }}
        className={cn(
          "absolute inset-y-0.5 rounded bg-primary shadow-sm",
          "motion-safe:transition-[left,scale] motion-safe:duration-[450ms] group-has-active:scale-95",
        )}
      />
      {options.map((option, i) => (
        <span
          key={option.value}
          aria-hidden
          className={cn(
            // 各档等宽，宽度跟最长的文字走，最窄 3.5rem。
            "relative flex min-w-14 items-center justify-center gap-1.5 px-2 text-xs whitespace-nowrap motion-safe:transition-colors",
            i === index ? "font-medium text-primary-foreground" : "text-muted-foreground",
          )}
        >
          {option.icon && <option.icon size={13} aria-hidden className="shrink-0" />}
          {option.label}
        </span>
      ))}
      <input
        ref={input}
        type="range"
        min={0}
        max={last}
        step={1}
        value={index}
        aria-label={plain(label)}
        aria-valuetext={options[index]?.label}
        onChange={(e) => onChange(options[Number(e.target.value)].value)}
        {...nativeRangeEdge(edge, 0, index === 0, index === last)}
        // 拖柄一档宽，到头时指针离边缘半档。
        onPointerMove={(e) => edge.move(e, e.currentTarget.clientWidth / options.length / 2)}
        // 和数字输入框一样：滚动设置页时不让滚轮改掉选项。
        onWheel={(e) => e.currentTarget.blur()}
        className={cn(
          "absolute inset-0 size-full cursor-pointer appearance-none opacity-0",
          "[&::-webkit-slider-thumb]:h-8 [&::-webkit-slider-thumb]:w-(--notch-thumb) [&::-webkit-slider-thumb]:appearance-none",
        )}
      />
    </span>
  );
}

/**
 * 胶囊滑块（设置页的 `Slider`、`PresetSlider`）的拖柄宽度（px）。拖柄不超出轨道，
 * 中心落在 15px 到 100% - 15px 之间，与 Radix 和原生 range 对拖柄的定位一致。
 * 改动时同步修改下面的 `w-[30px]`（轨道高 22px，看得见的拖柄四周各缩进 3px）。
 */
const PILL_THUMB = 30;

/**
 * 看得见的白色拖柄：带阴影，像一颗按钮压在轨道上。不含圆角：设置页用全圆，主面板随“圆角”设置，
 * 由使用处各自加。
 */
export const PILL_THUMB_LOOK = "bg-(--slider-thumb) shadow-[0_1px_3px_rgb(0_0_0/0.25),0_0_0_0.5px_rgb(0_0_0/0.1)]";

/** 胶囊滑块上位置 `p`（0–1，可以是 CSS 表达式）处拖柄中心的横坐标。 */
const pillAt = (p: number | string) => `calc(${PILL_THUMB / 2}px + ${p} * (100% - ${PILL_THUMB}px))`;

/** 胶囊滑块的浅色填充：从左端一直包住拖柄右边缘。 */
function PillFill({ p }: { p: number | string }) {
  return (
    <span
      aria-hidden
      style={{ width: `calc(${pillAt(p)} + ${PILL_THUMB / 2}px)` }}
      className="absolute inset-y-0 left-0 rounded-full bg-(--slider-fill)"
    />
  );
}

/** 胶囊滑块看得见的位置：弹簧写在 --pill-p 上，越过两端的部分截掉（改由弹性边界带出轨道）。 */
const PILL_SHOWN = "clamp(0, var(--pill-p), 1)";

/** 按下后指针移动超过这个距离（px）算拖动：拖柄改为紧跟指针，不再回弹。同主面板音量滑块。 */
const DRAG_SLOP = 3;

/**
 * 胶囊滑块看得见的白色拖柄，比拖柄区域四周各小 3px。按住时很快缩小一点，松手回弹放大（同主面板音量滑块）；
 * `pressed` 为表示按住的变体前缀，Tailwind 要看到完整类名，所以两种写法都列出来。
 */
function PillThumb({ p, pressed }: { p: string; pressed: "group-data-drag:" | "group-active:" }) {
  return (
    <span
      aria-hidden
      style={{ left: `calc(${pillAt(p)} - ${PILL_THUMB / 2}px)` }}
      className="absolute inset-y-0 w-[30px]"
    >
      <span
        className={cn(
          "absolute inset-[3px] rounded-full",
          PILL_THUMB_LOOK,
          "motion-safe:transition-[scale] motion-safe:duration-[400ms] ease-[cubic-bezier(0.3,1.6,0.5,1)]",
          pressed === "group-data-drag:"
            ? "group-data-drag:scale-86 group-data-drag:duration-100 group-data-drag:ease-out"
            : "group-active:scale-86 group-active:duration-100 group-active:ease-out",
        )}
      />
    </span>
  );
}

/** 胶囊滑块轨道上的刻度点，`points` 为各点位置（0–1）。 */
function PillTicks({ points }: { points: number[] }) {
  return points.map((p) => (
    <i
      key={p}
      aria-hidden
      style={{ left: pillAt(p) }}
      className="absolute top-1/2 size-1 -translate-1/2 rounded-full bg-muted-foreground/50"
    />
  ));
}

/**
 * 设置页滑块：胶囊形轨道，白色拖柄，拖动时拖柄变宽。数值连续。
 * 拖动时 `onChange`，松手（或键盘松开）时 `onCommit`。
 */
export function Slider({
  value,
  min,
  max,
  step,
  label,
  onChange,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const edge = useElasticEdge(root);
  const p = (value - min) / (max - min);
  /** 看得见的拖柄和填充按 --pill-p 画，点击轨道时带回弹，同主面板音量滑块（见 src/lib/slider-spring.ts）。 */
  const spring = useSliderSpring(root, "--pill-p", p, edge);
  /** 本次按下后还没拖动：值变化时回弹。 */
  const pressBounce = useRef(false);
  const downX = useRef(0);
  /** 按下时滑块的位置（与 Radix 换算数值时用的相同），没按着为 `null`。 */
  const downRect = useRef<DOMRect | null>(null);
  /** 正在拖动：拖柄跟着指针的连续位置走，不按步长一格一格跳，见 `spring.track`。 */
  const following = useRef(false);
  useLayoutEffect(() => {
    if (following.current) return;
    spring.to(p, pressBounce.current ? "bounce" : null);
    // spring 只读 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);
  const release = () => {
    setDragging(false);
    pressBounce.current = false;
    downRect.current = null;
    if (following.current) {
      following.current = false;
      // 拖柄停在指针处，与按步长取整后的数值最多差半格，收拢过去。
      spring.track(p, true);
    }
    edge.release();
  };
  return (
    <SliderPrimitive.Root
      ref={root}
      className="group relative flex h-[22px] w-full cursor-pointer touch-none items-center select-none"
      min={min}
      max={max}
      step={step}
      value={[value]}
      aria-label={plain(label)}
      data-drag={dragging || undefined}
      onPointerDown={(e) => {
        if (ignoreNonPrimary(e)) return;
        setDragging(true);
        pressBounce.current = true;
        downX.current = e.clientX;
        downRect.current = e.currentTarget.getBoundingClientRect();
        edge.press(e);
      }}
      onPointerMove={(e) => {
        const r = downRect.current;
        if (r && e.buttons) {
          const join = pressBounce.current && Math.abs(e.clientX - downX.current) > DRAG_SLOP;
          if (join) {
            pressBounce.current = false;
            following.current = true;
          }
          if (following.current) {
            spring.track(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), join);
          }
        }
        // 到头后还往外拖或按方向键时轨道往外带一下，见 src/lib/elastic.ts。
        edge.move(e);
      }}
      onPointerUp={release}
      onLostPointerCapture={release}
      onKeyDown={(e) => edge.keyDown(e, value <= min, value >= max)}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={([v]) => onCommit(v)}
    >
      {/* 看得见的部分自己画（PillTrack），Radix 的拖柄不可见，只负责焦点、键盘和读屏。 */}
      <SliderPrimitive.Track
        className={cn("relative h-full grow overflow-hidden rounded-full bg-(--slider-rail)", STRETCH_CLASS)}
      >
        <PillFill p={PILL_SHOWN} />
        <PillThumb p={PILL_SHOWN} pressed="group-data-drag:" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        className={cn(
          "block h-[22px] w-[30px] rounded-full",
          STRETCH_CLASS,
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      />
    </SliderPrimitive.Root>
  );
}

/** 找出 `value` 在档位中的位置：正好在某一档上为该档序号，否则按数值落在相邻两档之间。 */
function presetPosition(value: number | null, presets: PresetOption[]): number {
  const exact = presets.findIndex((preset) => preset.value === value);
  if (exact >= 0 || value === null) return Math.max(0, exact);
  let position = 0;
  presets.forEach((preset, i) => {
    if (preset.value === null || value < preset.value) return;
    const next = presets[i + 1]?.value;
    position = next == null ? i : i + Math.min(1, (value - preset.value) / (next - preset.value));
  });
  return position;
}

export type PresetOption = { value: number | null; label: string };

/**
 * 档位滑块（数值版）：轨道上方标出几个常用值，拖动或点击时吸附到档位，选中档位的标签抬起。
 * 档位按数值从小到大排列，`null`（如“跟随屏幕”）只能放在最前面。旁边仍配数字框可填任意值；
 * 值不在档位上时拖柄停在相邻两档之间，没有标签高亮。用透明的原生 range 接收操作。
 */
export function PresetSlider({
  value,
  presets,
  label,
  onChange,
}: {
  value: number | null;
  presets: PresetOption[];
  label: string;
  onChange: (value: number | null) => void;
}) {
  const last = presets.length - 1;
  const position = presetPosition(value, presets);
  const active = presets.findIndex((preset) => preset.value === value);
  const pick = (index: number) => {
    if (presets[index].value !== value) onChange(presets[index].value);
  };
  const spring = { transitionTimingFunction: NOTCH_SPRING };
  const box = useRef<HTMLSpanElement>(null);
  const edge = useElasticEdge(box);
  // 拖柄和填充按 --pill-p 画，换档时带回弹，同主面板音量滑块（见 src/lib/slider-spring.ts）：
  // 中间的档位越过再落定，到两端时拖柄贴住轨道，越过的部分由弹性边界把整条轨道往外带一下。
  const p = position / last;
  const pillSpring = useSliderSpring(box, "--pill-p", p, edge);
  useLayoutEffect(() => {
    pillSpring.to(p, "bounce");
    // pillSpring 只读 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);
  return (
    <span ref={box} className="group relative block pt-6 select-none">
      <span aria-hidden className="absolute inset-x-0 top-0 h-5 text-xs text-muted-foreground">
        {presets.map((preset, i) => (
          <span
            key={preset.label}
            style={{ left: pillAt(i / last), ...spring }}
            className={cn(
              "absolute -translate-x-1/2 whitespace-nowrap",
              "motion-safe:transition-[color,translate] motion-safe:duration-300",
              i === active && "-translate-y-0.5 font-medium text-primary",
            )}
          >
            {preset.label}
          </span>
        ))}
      </span>
      <span
        aria-hidden
        className={cn(
          "relative block h-[22px] overflow-hidden rounded-full bg-(--slider-rail)",
          // 到头后还往外拖或按方向键时轨道往外带一下，见 src/lib/elastic.ts。档位标签不动。
          STRETCH_CLASS,
          "group-has-focus-visible:ring-2 group-has-focus-visible:ring-ring",
        )}
      >
        <PillFill p={PILL_SHOWN} />
        <PillTicks points={presets.map((_, i) => i / last)} />
        <PillThumb p={PILL_SHOWN} pressed="group-active:" />
      </span>
      <input
        type="range"
        min={0}
        max={last}
        step={1}
        value={Math.round(position)}
        aria-label={plain(label)}
        aria-valuetext={active >= 0 ? presets[active].label : String(value)}
        onChange={(e) => pick(Number(e.target.value))}
        {...nativeRangeEdge(edge, PILL_THUMB / 2, position === 0, position === last)}
        // 值不在档位上时，点最近的那一档不触发 change，松手时补上。
        onPointerUp={(e) => {
          pick(Number(e.currentTarget.value));
          edge.release();
        }}
        // 和数字输入框一样：滚动设置页时不让滚轮改掉选项。
        onWheel={(e) => e.currentTarget.blur()}
        className={cn(
          "absolute inset-x-0 bottom-0 h-[22px] w-full cursor-pointer appearance-none opacity-0",
          // 原生拖柄与看得见的拖柄同宽，指针位置换算成档位时两端才对得上。
          "[&::-webkit-slider-thumb]:h-[22px] [&::-webkit-slider-thumb]:w-[30px] [&::-webkit-slider-thumb]:appearance-none",
        )}
      />
    </span>
  );
}
