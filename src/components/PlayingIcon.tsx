import { type HTMLAttributes, useEffect, useLayoutEffect, useRef, useState } from "react";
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
 * 各图标的对齐函数：读位置，返回写入偏移的函数（不用改时为 `undefined`）。
 * 统一先全部读、再全部写，同一批出现的图标只排版一次（读写交替时每个图标都要重新排版一次）。
 */
const snappers = new Set<() => (() => void) | undefined>();
let interval: ReturnType<typeof setInterval> | undefined;
let queued = false;

function snapAll() {
  queued = false;
  const writes = [...snappers].map((read) => read());
  for (const write of writes) write?.();
}

/** 本轮 JS 执行完、绘制之前统一对齐一次。 */
function queueSnap() {
  if (queued) return;
  queued = true;
  queueMicrotask(snapAll);
}

/**
 * 页面重新可见（打开面板）时再对齐一次：面板收起期间动画暂停，出现时量到的可能是行移动、
 * 缩放动画中途的位置；等这些动画走完（约 0.2 秒）再量。
 */
function onVisible() {
  if (document.visibilityState === "visible") setTimeout(snapAll, 300);
}

function addSnapper(read: () => (() => void) | undefined) {
  snappers.add(read);
  queueSnap();
  if (!interval) {
    // 位置还会因设置（界面密度、字号）、滚动、行移动而变，每秒检查一次；位置没变时只读不写。
    interval = setInterval(snapAll, 1000);
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    snappers.delete(read);
    if (snappers.size === 0) {
      clearInterval(interval);
      interval = undefined;
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/**
 * 当前的设备像素比，窗口移到缩放不同的显示器或改了系统缩放时更新。返回的 `update` 供每秒的
 * 对齐检查再核对一次（模拟缩放时实测不触发媒体查询的 change 事件，不完全依赖它）。
 */
function useDevicePixelRatio() {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const update = () => setDpr(window.devicePixelRatio || 1);
  useEffect(() => {
    const query = matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(window.devicePixelRatio || 1);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [dpr]);
  return [dpr, update] as const;
}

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
  const [dpr, updateDpr] = useDevicePixelRatio();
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
    let shift = { x: 0, y: 0 };
    const removeSnapper = addSnapper(() => {
      // 缩放变了：重新渲染，按新的缩放重算尺寸，重建后再对齐。
      if ((window.devicePixelRatio || 1) !== dpr) return updateDpr;
      const rect = el.querySelector(".audio-bar")?.getBoundingClientRect();
      if (!rect) return;
      const x = (rect.left - shift.x) * dpr;
      const y = (rect.top - shift.y) * dpr;
      const next = { x: (Math.round(x) - x) / dpr, y: (Math.round(y) - y) / dpr };
      // 差不到 0.01 个物理像素就不改，免得每秒都让样式失效。
      if (Math.abs(next.x - shift.x) * dpr < 0.01 && Math.abs(next.y - shift.y) * dpr < 0.01) return;
      return () => {
        shift = next;
        el.style.translate = `${shift.x}px ${shift.y}px`;
      };
    });
    return () => {
      removeSnapper();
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
