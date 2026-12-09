import { useEffect, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "@/lib/motion";

/** 滚动时长与曲线：略微越过目标再回弹，像里程表的数字轮。 */
const ROLL = "transform 420ms cubic-bezier(0.25, 1.35, 0.45, 1)";
/**
 * 每格的高度：行高取整到整像素。字号缩放后行高常是小数（如 17.6px），按格平移时停在第 10 格
 * （9 进位到 0 后的“0”）的平移量也是小数，文字画在半像素上，看起来比别的数字低一点。
 */
const CELL = "round(1lh, 1px)";

/** 两次变化间隔短于此（拖动滑块、快速滚动滚轮）时直接跳到新数字，免得数字转成一团看不清。 */
const FAST_MS = 120;

/**
 * 一位数字：竖排两轮 0–9，只露出一格。数值变大时向上滚、变小时向下滚，
 * 跨过 9 → 0 时继续沿同一方向滚；快滚出两轮的范围时先无动画地挪回等价的位置。
 */
function Reel({ digit, rising }: { digit: number; rising: boolean }) {
  const strip = useRef<HTMLSpanElement>(null);
  /** 当前停在第几格（0–19），格内数字为 `position % 10`。 */
  const position = useRef(digit);
  /** 上次变化的时间；首次显示为 0，直接放到位置上。 */
  const last = useRef(0);
  // 方向只在数字变化时读取：数值变小后外层再渲染一次（值不变）时 rising 会变回 true，
  // 若作为依赖会让正在往下滚的数字被当成又一次变化，直接跳到终点。
  const risingRef = useRef(rising);
  risingRef.current = rising;

  // 直接改样式，不经过 React 状态：每次变化只按与上次的间隔决定滚动还是直接跳。
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const place = (p: number, transition: string) => {
      el.style.transition = transition;
      el.style.transform = `translateY(calc(${-p} * ${CELL}))`;
    };
    const now = performance.now();
    const reduced = reducedMotion();
    const instant = last.current === 0 || now - last.current < FAST_MS || reduced;
    last.current = now;
    let from = position.current;
    if (instant) {
      position.current = digit;
      return place(digit, "none");
    }
    if (digit === from % 10) return;
    let to = from - (from % 10) + digit;
    if (risingRef.current && to < from) to += 10;
    if (!risingRef.current && to > from) to -= 10;
    // 超出两轮的范围：先挪回相差 10 格的等价位置，强制重排后再滚。
    if (to > 19 || to < 0) {
      const shift = to > 19 ? -10 : 10;
      from += shift;
      to += shift;
      place(from, "none");
      void el.offsetHeight;
    }
    position.current = to;
    place(to, ROLL);
  }, [digit]);

  return (
    <span className="inline-block overflow-hidden" style={{ height: CELL }}>
      <span ref={strip} className="flex flex-col">
        {Array.from({ length: 20 }, (_, n) => (
          <span key={n} style={{ height: CELL }}>
            {n % 10}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * 整数，数字变化时每一位像里程表一样滚动。仅用于显示，读屏文字由外层提供。
 * `decimals`：显示为 `value / 10^decimals` 的小数，如 `value` 为 150、`decimals` 为 2 时显示“1.50”。
 */
export function RollingNumber({ value, decimals = 0 }: { value: number; decimals?: number }) {
  const previous = useRef(value);
  useEffect(() => {
    previous.current = value;
  }, [value]);
  const rising = value >= previous.current;
  const chars = (value / 10 ** decimals).toFixed(decimals).split("");
  // 顶端对齐：数字轮裁掉了溢出，基线落在底边，按基线对齐会让后面的“%”偏低。
  return (
    <span aria-hidden className="inline-flex align-top tabular-nums">
      {/* 按位（个、十、百）作 key：位数变化时已有的位继续滚动，新出现的位直接显示。 */}
      {chars.map((c, i) =>
        c === "." ? (
          <span key="point">.</span>
        ) : (
          <Reel key={chars.length - i} digit={Number(c)} rising={rising} />
        ),
      )}
    </span>
  );
}
