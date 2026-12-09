import * as SliderPrimitive from "@radix-ui/react-slider";
import { Feather, Zap } from "lucide-react";
import { useRef, useState } from "react";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { anchorStyle, useBubbleAnchors, ValueBubble } from "@/components/ValueBubble";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { AMP_BOOST_MIN, type AmpKind, REDUCE_MAX, REDUCE_MIN } from "@/stores/settings";

/** 两种条的图标、下限和每格的百分比。100% 即没有放大 / 减小。 */
const KINDS = {
  boost: { icon: Zap, tooltip: t.amp.boost, min: AMP_BOOST_MIN, step: 10 },
  reduce: { icon: Feather, tooltip: t.amp.reduce, min: REDUCE_MIN, step: 1 },
} as const;

/**
 * 主面板音量条下方的细增幅条（增幅器，100%–`max`）或减小条（音量减小，1%–100%）：100% 为原音量。
 * 拖动时 `onChange`（只改后端，不写设置），松手时 `onCommit`。左侧图标的宽度与音量条左侧的静音按钮相同，
 * 两条滑块左端对齐。右侧数字与音量数字一样，点击后可直接输入。
 * `valueOnHover`：只在悬停或键盘焦点在这一行（`VolumeRow`）时显示。
 * `bubble`：不显示应用名称时，数字改为拖柄上方的气泡（不能输入），条伸到最右端，与音量条对齐。
 */
export function BoostBar({
  kind = "boost",
  label,
  value,
  max = REDUCE_MAX,
  onChange,
  onCommit,
  valueOnHover = false,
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
  valueOnHover?: boolean;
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
            <RollingNumber value={value} />%
          </ValueBubble>
        )}
      </SliderPrimitive.Root>
      {!bubble && (
        <BoostValue
          label={label}
          value={value}
          min={min}
          max={max}
          step={step}
          onHover={valueOnHover}
          onDone={(v) => {
            onChange(v);
            onCommit(v);
          }}
        />
      )}
    </div>
  );
}

/** 增幅 / 减小数字：点击变为输入框，Enter 确认，Esc 取消，↑ / ↓ 每次一格。写法同 `VolumeRow` 的音量数字。 */
function BoostValue({
  label,
  value,
  min,
  max,
  step,
  onHover,
  onDone,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onHover: boolean;
  onDone: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));

  const finish = () => {
    const next = Number.parseInt(draft ?? "", 10);
    setDraft(null);
    if (cancelled.current || Number.isNaN(next)) return;
    onDone(clamp(next));
  };

  if (draft !== null) {
    return (
      <input
        autoFocus
        aria-label={fmt(t.amp.boostInputLabel, { label, min, max })}
        inputMode="numeric"
        maxLength={4}
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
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
            const current = Number.parseInt(draft, 10) || min;
            setDraft(String(clamp(current + (e.key === "ArrowUp" ? step : -step))));
          }
        }}
        className={cn(
          "h-[1.7em] w-[4.5em] shrink-0 rounded-sm border border-primary/60 bg-background px-1 text-right text-xs tabular-nums",
          "text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring",
        )}
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={`${label} ${value}%`}
      onClick={() => {
        cancelled.current = false;
        setDraft(String(value));
      }}
      className={cn(
        // 宽度按字号（em）留足“2000%”的位置，不换行：调大字号时也不会折成两行。
        "min-w-[4.5em] shrink-0 rounded-sm px-1 text-right whitespace-nowrap text-xs tabular-nums text-muted-foreground transition-opacity",
        "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        onHover && "opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100",
      )}
    >
      <RollingNumber value={value} />%
    </button>
  );
}
