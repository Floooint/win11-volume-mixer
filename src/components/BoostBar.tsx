import * as SliderPrimitive from "@radix-ui/react-slider";
import { Zap } from "lucide-react";
import { useRef, useState } from "react";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { AMP_BOOST_MIN } from "@/stores/settings";

/** 拖动增幅条时每格的百分比。 */
const STEP = 10;

/**
 * 主面板音量条下方的细增幅条（增幅器）：100% 为原音量。拖动时 `onChange`（只改增益，不写设置），
 * 松手时 `onCommit`。左侧图标的宽度与音量条左侧的静音按钮相同，两条滑块左端对齐。
 * 右侧数字与音量数字一样，点击后可直接输入。`valueOnHover`：只在悬停或键盘焦点在这一行（`VolumeRow`）时显示。
 */
export function BoostBar({
  label,
  value,
  max,
  onChange,
  onCommit,
  valueOnHover = false,
  className,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  valueOnHover?: boolean;
  className?: string;
}) {
  return (
    <div data-no-details className={cn("flex items-center gap-1", className)}>
      <Tooltip content={t.amp.boost}>
        <span
          className={cn(
            "-ml-1.5 flex w-7 shrink-0 justify-center transition-colors",
            // 100% 即没有放大：图标变灰，一眼看出哪些在放大。
            value > AMP_BOOST_MIN ? "text-primary/80" : "text-muted-foreground",
          )}
        >
          <Zap size={12} aria-hidden />
        </span>
      </Tooltip>
      <SliderPrimitive.Root
        aria-label={label}
        min={AMP_BOOST_MIN}
        max={max}
        step={STEP}
        value={[Math.min(value, max)]}
        onValueChange={([v]) => v !== undefined && onChange(v)}
        onValueCommit={([v]) => v !== undefined && onCommit(v)}
        className="relative flex h-4 min-w-0 flex-1 touch-none items-center select-none"
      >
        <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-muted">
          <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary/70" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          className={cn(
            "block size-2.5 rounded-full bg-primary shadow-sm transition-transform",
            "hover:scale-125 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          )}
        />
      </SliderPrimitive.Root>
      <BoostValue
        label={label}
        value={value}
        max={max}
        onHover={valueOnHover}
        onDone={(v) => {
          onChange(v);
          onCommit(v);
        }}
      />
    </div>
  );
}

/** 增幅数字：点击变为输入框，Enter 确认，Esc 取消，↑ / ↓ 每次 10%。写法同 `VolumeRow` 的音量数字。 */
function BoostValue({
  label,
  value,
  max,
  onHover,
  onDone,
}: {
  label: string;
  value: number;
  max: number;
  onHover: boolean;
  onDone: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  const clamp = (v: number) => Math.min(max, Math.max(AMP_BOOST_MIN, v));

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
        aria-label={fmt(t.amp.boostInputLabel, { label, min: AMP_BOOST_MIN, max })}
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
            const current = Number.parseInt(draft, 10) || AMP_BOOST_MIN;
            setDraft(String(clamp(current + (e.key === "ArrowUp" ? STEP : -STEP))));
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
