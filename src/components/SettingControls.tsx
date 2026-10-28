import * as SelectPrimitive from "@radix-ui/react-select";
import * as SliderPrimitive from "@radix-ui/react-slider";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { RotateCcw } from "@/components/animate-ui/icons/rotate-ccw";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { rich } from "@/components/RichText";
import { Ripple } from "@/components/Ripple";
import { Tooltip } from "@/components/Tooltip";
import { ignoreNonPrimary } from "@/components/VolumeSlider";
import { plain } from "@/lib/rich-text";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";

/** 标题右上角的问号，悬停或聚焦时显示说明。 */
function Help({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children}>
      <button
        type="button"
        aria-label={fmt(t.controls.helpLabel, { label })}
        className={cn(
          // 上标样式的问号，颜色较浅，不抢标题的注意力；悬停时加深。
          "-mt-1 inline-flex size-3.5 items-center justify-center rounded-sm",
          "text-[11px] leading-none font-semibold text-muted-foreground/50",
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
          {rich(title)}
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
        {!isDefault && onReset && (
          <IconButton
            label={fmt(t.controls.resetLabel, { title: plain(title) })}
            onClick={onReset}
            className="size-7"
          >
            <RotateCcw size={14} />
          </IconButton>
        )}
        {children}
      </span>
    </div>
  );
  const belowContent = below && (
    <div className={cn("pr-3.5 pb-3", nested || Icon ? TEXT_INDENT : "pl-3.5")}>{below}</div>
  );
  if (nested) {
    return (
      <div>
        {head}
        {belowContent}
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-border bg-card">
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
              className="rounded border border-border bg-muted px-1 font-sans text-[11px] leading-4"
            >
              {part}
            </kbd>
          ))
        ) : (
          <span className="text-xs text-muted-foreground">{t.common.notSet}</span>
        )}
      </button>
      {recording && (
        <span className="mt-0.5 text-[11px] text-muted-foreground">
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

/** Win11 风格开关。 */
export function Switch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={plain(label)}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-10 shrink-0 items-center rounded-full border transition-colors",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        checked ? "border-primary bg-primary" : "border-muted-foreground/60 bg-transparent",
      )}
    >
      <span
        className={cn(
          "absolute size-3 rounded-full transition-all duration-150 ease-out",
          checked ? "left-5.5 bg-primary-foreground" : "left-0.75 bg-muted-foreground",
        )}
      />
    </button>
  );
}

/**
 * 整数输入框。输入过程中允许临时的非法值，失焦或回车时再修正到范围内并保存。
 * `optional` 时允许清空：清空表示使用默认值（`placeholder` 显示默认值）。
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
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      // 输入框有焦点时，滚动设置页的滚轮会被浏览器用来增减数值（悄悄改掉设置）。滚动时先失焦，
      // 滚轮只用来滚动页面。
      onWheel={(e) => e.currentTarget.blur()}
      className="w-20 rounded-md border border-input bg-background px-2 py-1 text-right text-foreground placeholder:text-muted-foreground"
    />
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
          "relative isolate inline-flex h-8 min-w-24 shrink-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 whitespace-nowrap",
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

/** 设置页滑块，外观与音量滑块一致。拖动时 `onChange`，松手（或键盘松开）时 `onCommit`。 */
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
  return (
    <SliderPrimitive.Root
      className="relative flex h-7 w-full cursor-pointer touch-none items-center select-none"
      min={min}
      max={max}
      step={step}
      value={[value]}
      aria-label={plain(label)}
      onPointerDown={ignoreNonPrimary}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={([v]) => onCommit(v)}
    >
      <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-muted-foreground/25">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        className={cn(
          "relative block size-4 rounded-full border-4 border-primary bg-background shadow-sm",
          "transition-[border-width] duration-150 hover:border-[3px] active:border-[5px]",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          "after:absolute after:-inset-2 after:rounded-full after:content-['']",
        )}
      />
    </SliderPrimitive.Root>
  );
}
