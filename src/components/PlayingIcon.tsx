import { type HTMLAttributes, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * 每根竖条的长度变化（占最长的比例），取自 animate-ui 的 AudioLines 中间四根，
 * 最短不低于 0.25，免得缩成一个点。`[位置, 长度]`，1.5 秒一轮。
 */
const BARS: [number, number][][] = [
  [[0, 0.55], [1 / 3, 1], [2 / 3, 0.25], [1, 0.55]],
  [[0, 0.9], [0.25, 0.55], [0.5, 0.9], [0.75, 0.35], [1, 0.9]],
  [[0, 0.35], [0.25, 0.75], [0.5, 0.45], [0.75, 1], [1, 0.35]],
  [[0, 0.65], [0.25, 0.25], [0.5, 0.75], [0.75, 0.35], [1, 0.65]],
];

/**
 * “播放中”图标：四根圆头竖条上下伸缩。界面动效减弱或关闭时也照常播放。
 *
 * 只用 transform 动画（Web Animations），由合成器播放、不占主线程；animate-ui 的 AudioLines
 * 每帧用 JS 改 SVG 属性，有应用在播放时每帧都触发一次布局。整根竖条直接纵向缩放会把圆头压扁，
 * 所以每根分上下两个裁剪框（index.css 的 .audio-bar），框里各有一段“圆头 + 长条”，只上下平移，
 * 多出的部分被框裁掉。交界处是裁剪框的边，落在整物理像素上，动的时候不露缝（两段互相重叠的
 * 做法，交界处的抗锯齿会透出一条浅缝）。下面那段不用旋转得到：转 180° 后合成器的抗锯齿和上面那段
 * 错开约半个像素，交界处能看出来。
 *
 * 竖条宽度和间隔按物理像素取整：缩放为 125% 等时，按 CSS 像素算出的小数宽度会让竖条发虚、
 * 间隔忽宽忽窄。`size` 为高度，宽度随竖条取整后的结果。
 */
export function PlayingIcon({
  size,
  className,
  style,
  ...props
}: { size: number } & HTMLAttributes<HTMLSpanElement>) {
  const dpr = window.devicePixelRatio || 1;
  const bar = Math.max(2, Math.round((size * dpr) / 6.5)) / dpr;
  const gap = Math.max(1, Math.round((bar * dpr * 3) / 4)) / dpr;
  // 高度取偶数个物理像素，上下两个裁剪框的交界才落在整物理像素上。
  const height = (2 * Math.round((size * dpr * 5) / 12)) / dpr;
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const options = { duration: 1500, iterations: Infinity };
    const animations = [...el.children].flatMap((barEl, i) => {
      // 长度为 `length` 时两端各往里收 (1 − length) × 高度 / 2：上面那段往下移，下面那段往上移。
      const keyframes = (sign: number) =>
        BARS[i].map(([offset, length]) => ({
          offset,
          transform: `translateY(${(sign * (1 - length) * height) / 2}px)`,
          easing: "ease-in-out",
        }));
      const [top, bottom] = barEl.children;
      return [
        top.firstElementChild!.animate(keyframes(1), options),
        bottom.firstElementChild!.animate(keyframes(-1), options),
      ];
    });

    // 位置也要落在整物理像素上（如 125% 时 65px 在 81.25 个物理像素处）：横向不齐时每根竖条
    // （各自是合成层）的抗锯齿不同，看起来粗细、间隔不一；纵向不齐时上下两段的交界会发虚。
    // 行出现时有缩放动画，结束后再对齐一次。
    let shift = { x: 0, y: 0 };
    const snap = () => {
      const rect = el.querySelector(".audio-bar")?.getBoundingClientRect();
      if (!rect) return;
      const x = (rect.left - shift.x) * dpr;
      const y = (rect.top - shift.y) * dpr;
      shift = { x: (Math.round(x) - x) / dpr, y: (Math.round(y) - y) / dpr };
      el.style.translate = `${shift.x}px ${shift.y}px`;
    };
    snap();
    const timer = setTimeout(snap, 300);
    return () => {
      clearTimeout(timer);
      for (const a of animations) a.cancel();
    };
  }, [dpr, bar, height]);

  return (
    <span
      ref={ref}
      role={props["aria-label"] ? "img" : undefined}
      aria-hidden={props["aria-label"] ? undefined : true}
      className={cn("inline-flex items-center", className)}
      style={{ height: size, gap, ...style }}
      {...props}
    >
      {BARS.map((_, i) => (
        <span key={i} className="audio-bar" style={{ width: bar, height }}>
          <span>
            <span />
          </span>
          <span>
            <span />
          </span>
        </span>
      ))}
    </span>
  );
}
