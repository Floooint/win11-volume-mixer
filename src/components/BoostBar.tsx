import * as SliderPrimitive from "@radix-ui/react-slider";
import { Feather, Zap } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { anchorStyle, useBubbleAnchors, ValueBubble } from "@/components/ValueBubble";
import { DRAG_SLOP, ignoreNonPrimary, PRESS_LOOK, thumbX } from "@/components/VolumeSlider";
import { STRETCH_CLASS, useElasticEdge } from "@/lib/elastic";
import { useSliderSpring } from "@/lib/slider-spring";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import {
  AMP_BOOST_MAX,
  AMP_BOOST_MIN,
  type AmpKind,
  ampBoostMax,
  REDUCE_MAX,
  REDUCE_MIN,
  useSettingsStore,
} from "@/stores/settings";

/** 倍数的写法：内部按百分比存（150 即 1.5 倍），界面上写“1.50x”。 */
export const multiplier = (percent: number) => `${(percent / 100).toFixed(2)}x`;

/**
 * 两种条的图标、下限和从 `v` 往上一格的百分比。100% 即没有放大 / 减小。
 * 增幅每格是所在数量级的十分之一（1–10 倍每格 0.1 倍，10–100 倍每格 1 倍，100–1000 倍每格 10 倍）：
 * 默认最高 10 倍时和以前一样均匀；允许到 1000 倍时每个数量级占条上一样长，低倍数仍然调得细。
 */
const KINDS = {
  boost: { icon: Zap, tooltip: t.amp.boost, min: AMP_BOOST_MIN, step: (v: number) => 10 ** (Math.floor(Math.log10(v)) - 1) },
  reduce: { icon: Feather, tooltip: t.amp.reduce, min: REDUCE_MIN, step: () => 1 },
} as const;

/** 条上能停的值（百分比，从小到大），拖柄的位置按序号均分。 */
function levelsOf(min: number, max: number, step: (v: number) => number): number[] {
  const levels: number[] = [];
  for (let v = min; v < max; v += step(v)) levels.push(v);
  levels.push(max);
  return levels;
}

/** `value` 在条上的位置（0–1）；输入的值不在格上时按相邻两格插值。 */
function positionOf(levels: number[], value: number): number {
  const i = levels.findIndex((level) => level >= value);
  if (i <= 0) return i === 0 ? 0 : 1;
  const before = levels[i - 1];
  return (i - 1 + (value - before) / (levels[i] - before)) / (levels.length - 1);
}

/** 看得见的拖柄直径（size-2.5），改动时同步修改。 */
const THUMB = "10px";

/**
 * 主面板音量条下方的细增幅条（增幅器，1.00x–`max`）或减小条（音量减小，0.01x–1.00x）：1.00x 为原音量。
 * 拖动时 `onChange`（只改后端，不写设置），松手时 `onCommit`。左侧图标的宽度与音量条左侧的静音按钮相同。
 * 图标后面一直显示倍数（宽度按当前最大增幅固定，倍数变化时条不跟着变长变短），点击后可直接输入；
 * 条伸到最右端，与音量条右端对齐。手感同主面板音量条：点击轨道时拖柄回弹、到头后还往外拖时轨道往外带、
 * 按住时拖柄缩小（随“按住变形”设置）。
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
  /** 设置“按住变形”：按着时拖柄缩小，见 PRESS_LOOK。 */
  const morph = useSettingsStore((s) => s.settings?.sliderPressMorph ?? true);
  const levels = useMemo(() => levelsOf(min, max, step), [min, max, step]);
  const last = levels.length - 1;
  const p = positionOf(levels, value);
  const index = Math.round(p * last);

  const rootRef = useRef<HTMLSpanElement>(null);
  /** 到头后还往外拖或按方向键时轨道往外带一下，见 src/lib/elastic.ts。 */
  const edge = useElasticEdge(rootRef);
  /** 看得见的拖柄和填充按 --vol-p 画，点击轨道时带回弹，同主面板音量条（见 src/lib/slider-spring.ts）。 */
  const spring = useSliderSpring(rootRef, "--vol-p", p, edge);
  /** 本次按下后还没拖动：值变化时回弹。 */
  const pressBounce = useRef(false);
  const downX = useRef(0);
  /** 按下时滑块的位置（与 Radix 换算数值时用的相同），没按着为 `null`。 */
  const downRect = useRef<DOMRect | null>(null);
  /** 正在拖动：拖柄跟着指针的连续位置走，不一格一格跳，见 `spring.track`。 */
  const following = useRef(false);
  useLayoutEffect(() => {
    if (following.current) return;
    spring.to(p, pressBounce.current ? "bounce" : null);
    // spring 只读 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);
  const release = () => {
    setPressed(false);
    pressBounce.current = false;
    downRect.current = null;
    if (following.current) {
      following.current = false;
      // 拖柄停在指针处，与取整后的数值最多差半格，收拢过去。
      spring.track(p, true);
    }
    edge.release();
  };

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
        ref={rootRef}
        aria-label={label}
        min={0}
        max={last}
        step={1}
        value={[index]}
        data-drag={(pressed && morph) || undefined}
        onValueChange={([i]) => i !== undefined && onChange(levels[i])}
        onValueCommit={([i]) => i !== undefined && onCommit(levels[i])}
        onPointerDown={(e) => {
          if (ignoreNonPrimary(e)) return;
          setPressed(true);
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
          // Radix 拖动时捕获了指针，拖到条外面也会收到。
          edge.move(e);
        }}
        onPointerUp={release}
        onLostPointerCapture={release}
        onKeyDown={(e) => edge.keyDown(e, index <= 0, index >= last)}
        style={bubble ? anchorStyle(anchors.range) : undefined}
        // 命名的 group：外层（如设置行）也可能带 group，悬停那里时拖柄不该跟着放大。
        className="group group/boost relative flex h-4 min-w-0 flex-1 cursor-pointer touch-none items-center select-none"
      >
        {/*
          看得见的填充和拖柄按 --vol-p 自己画（同主面板音量条），Radix 的拖柄不可见，只负责焦点、键盘和读屏。
          弹性边界只平移看得见的部分（STRETCH_CLASS），根元素是点击区域，不动。
        */}
        <SliderPrimitive.Track
          className={cn("relative h-1 grow overflow-hidden rounded-full bg-muted", STRETCH_CLASS)}
        >
          <span
            style={{ width: thumbX(THUMB) }}
            className="absolute inset-y-0 left-0 rounded-full bg-primary/70"
          />
        </SliderPrimitive.Track>
        <span
          aria-hidden
          style={{
            ...(bubble ? anchorStyle(anchors.thumb) : undefined),
            left: `calc(${thumbX(THUMB)} - ${THUMB} / 2)`,
          }}
          className={cn(
            "pointer-events-none absolute top-1/2 size-2.5 -translate-y-1/2",
            STRETCH_CLASS,
            "motion-safe:transition-[scale] group-hover/boost:scale-125",
          )}
        >
          <span className={cn("absolute inset-0 rounded-full bg-primary shadow-sm", PRESS_LOOK)} />
        </span>
        <SliderPrimitive.Thumb
          className={cn(
            "block size-2.5 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            STRETCH_CLASS,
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
 * 写法同 `VolumeRow` 的音量数字：看不见的最大倍数撑出固定宽度，输入框叠在同一位置、同宽。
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
  step: (v: number) => number;
  onDone: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  /** 增幅条和减小条都按当前最大增幅撑宽，各行的条从同一处开始。 */
  const widest = useSettingsStore((s) => multiplier(s.settings ? ampBoostMax(s.settings) : AMP_BOOST_MAX));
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
        maxLength={Math.max(5, widest.length - 1)}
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
            // 往下一格按下面那一格的大小算：1000% 往下是 990%，不是 900%。
            const next = clamp(
              e.key === "ArrowUp" ? current + step(current) : current - step(current - 1),
            );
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
        {widest}
      </span>
      {field}
    </span>
  );
}
