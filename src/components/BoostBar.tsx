import * as SliderPrimitive from "@radix-ui/react-slider";
import { Feather, Zap } from "lucide-react";
import { useRef, useState } from "react";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { anchorStyle, useBubbleAnchors, ValueBubble } from "@/components/ValueBubble";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { AMP_BOOST_MIN, type AmpKind, REDUCE_MAX, REDUCE_MIN } from "@/stores/settings";

/** 倍数的写法：内部按百分比存（150 即 1.5 倍），界面上写“1.50x”。 */
export const multiplier = (percent: number) => `${(percent / 100).toFixed(2)}x`;

/** 两种条的图标、下限和每格的百分比。100% 即没有放大 / 减小。 */
const KINDS = {
  boost: { icon: Zap, tooltip: t.amp.boost, min: AMP_BOOST_MIN, step: 10 },
  reduce: { icon: Feather, tooltip: t.amp.reduce, min: REDUCE_MIN, step: 1 },
} as const;

/**
 * 主面板音量条下方的细增幅条（增幅器，1.00x–`max`）或减小条（音量减小，0.01x–1.00x）：1.00x 为原音量。
 * 拖动时 `onChange`（只改后端，不写设置），松手时 `onCommit`。左侧图标的宽度与音量条左侧的静音按钮相同。
 * 图标后面一直显示倍数（宽度按最宽的“20.00x”固定，倍数变化时条不跟着变长变短），点击后可直接输入；
 * 条伸到最右端，与音量条右端对齐。
 * `bubble`：不显示应用名称时，倍数改为拖柄上方的气泡（不能输入），条从图标后面开始，与音量条对齐。
 */
export function BoostBar({
  kind = "boost",
  label,
  value,
  max = REDUCE_MAX,
  onChange,
  onCommit,
  bubble = false,
  className,
}: {
  kind?: AmpKind;
  label: string;
  value: number;
  /** 增幅条的上限；减小条固定为 100%。 */
  max?: number;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  bubble?: boolean;
  className?: string;
}) {
  const { icon: Icon, tooltip, min, step } = KINDS[kind];
  const anchors = useBubbleAnchors();
  /** 按着这条时显示它的气泡（拖出这一行也显示），见 src/index.css 的 [data-value-bubble]。 */
  const [pressed, setPressed] = useState(false);
  return (
    <div
      data-no-details
      data-amp-bar
      data-pressed={pressed || undefined}
      className={cn("flex items-center gap-1", className)}
    >
      <Tooltip content={tooltip}>
        <span
          className={cn(
            "-ml-1.5 flex w-7 shrink-0 justify-center transition-colors",
            // 100% 即没有放大 / 减小：图标变灰，一眼看出哪些在生效。
            value !== 100 ? "text-primary/80" : "text-muted-foreground",
          )}
        >
          <Icon size={12} aria-hidden />
        </span>
      </Tooltip>
      {!bubble && (
        <BoostValue
          label={label}
          value={value}
          min={min}
          max={max}
          step={step}
          onDone={(v) => {
            onChange(v);
            onCommit(v);
          }}
        />
      )}
      <SliderPrimitive.Root
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[Math.min(value, max)]}
        onValueChange={([v]) => v !== undefined && onChange(v)}
        onValueCommit={([v]) => v !== undefined && onCommit(v)}
        onPointerDown={() => setPressed(true)}
        onPointerUp={() => setPressed(false)}
        onLostPointerCapture={() => setPressed(false)}
        style={bubble ? anchorStyle(anchors.range) : undefined}
        className="relative flex h-4 min-w-0 flex-1 touch-none items-center select-none"
      >
        <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-muted">
          <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary/70" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          style={bubble ? anchorStyle(anchors.thumb) : undefined}
          className={cn(
            "block size-2.5 rounded-full bg-primary shadow-sm transition-transform",
            "hover:scale-125 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          )}
        />
        {bubble && (
          <ValueBubble kind="amp" anchors={anchors}>
            <RollingNumber value={value} decimals={2} />x
          </ValueBubble>
        )}
      </SliderPrimitive.Root>
    </div>
  );
}

/**
 * 增幅 / 减小倍数：点击变为输入框（输入倍数，如 1.5），Enter 确认，Esc 取消，↑ / ↓ 每次一格。
 * 写法同 `VolumeRow` 的音量数字：看不见的“20.00x”撑出固定宽度，输入框叠在同一位置、同宽。
 */
function BoostValue({
  label,
  value,
  min,
  max,
  step,
  onDone,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onDone: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  /** 输入的倍数换成百分比，输不出数字时为 `NaN`。 */
  const parse = (text: string) => Math.round(Number.parseFloat(text) * 100);

  const finish = () => {
    const next = parse(draft ?? "");
    setDraft(null);
    if (cancelled.current || Number.isNaN(next)) return;
    onDone(clamp(next));
  };

  const field =
    draft !== null ? (
      <input
        autoFocus
        aria-label={fmt(t.amp.boostInputLabel, { label, min: multiplier(min), max: multiplier(max) })}
        inputMode="decimal"
        maxLength={5}
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.]/g, ""))}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelled.current = true;
            e.currentTarget.blur();
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const current = parse(draft) || min;
            const next = clamp(current + (e.key === "ArrowUp" ? step : -step));
            setDraft((next / 100).toFixed(2));
          }
        }}
        className={cn(
          // 叠在格子上、不参与撑宽，高度比文字略高，上下居中。
          "absolute inset-x-0 top-1/2 h-5 -translate-y-1/2 rounded-sm border border-primary/60 bg-background px-1",
          "text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring",
        )}
      />
    ) : (
      <button
        type="button"
        aria-label={`${label} ${multiplier(value)}`}
        onClick={() => {
          cancelled.current = false;
          setDraft((value / 100).toFixed(2));
        }}
        className={cn(
          "col-start-1 row-start-1 rounded-sm px-1 text-left text-muted-foreground",
          "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        <RollingNumber value={value} decimals={2} />x
      </button>
    );
  return (
    // 不换行、不被压缩；按字号（em）撑宽，调大字号时也放得下。
    <span className="relative grid shrink-0 text-xs whitespace-nowrap tabular-nums">
      <span aria-hidden className="invisible col-start-1 row-start-1 px-1">
        20.00x
      </span>
      {field}
    </span>
  );
}
