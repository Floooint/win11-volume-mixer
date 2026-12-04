import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  type WheelEvent,
} from "react";
import { reducedMotion } from "@/lib/motion";
import { useSettingsStore } from "@/stores/settings";

/*
 * 弹性边界：滑块到头后还往外拖、滚滚轮或按方向键时，看得见的轨道和拖柄整体往外带出一点，
 * 松开后弹回。带出的距离（px）写到 `target` 元素的 --edge-stretch 上，要平移的元素加 STRETCH_CLASS。
 * 设置“回弹动画”为关时不生效（滑块不分内部、外部），界面动效为减弱或关闭时也不生效。
 */

/**
 * 手感参数，调回弹改这里：
 * - `max`：最多带出多少 px。
 * - `stiffness`、`damping`：弹回 0 的弹簧。刚度越大弹得越快；阻尼越小越“弹”，弹回时越过原位越多、晃得越久
 *   （阻尼 ÷ (2 × √刚度) 小于 1 才会越过原位，越小晃得越明显）。
 * - `kick`：滚轮、方向键到头时每次推一下的速度（px/s），越大单次带出越远；越靠近 `max` 推得越少。
 */
const TUNING = {
  /** 滑块到头：主面板滑块旁边紧挨着静音按钮，所以上限很小；单次约带出 3px，略欠阻尼，基本不晃。 */
  "--edge-stretch": { max: 6, stiffness: 200, damping: 24, kick: 110 },
  /**
   * 列表、页面滚到头：比滑块上限大、阻尼略小，弹回时稍微越过原位（2026-12-03 试过 12 / 800 / 20 / 350，
   * 一格约 7.6px、弹回越过原位约 2.3px，用户觉得太弹；2026-12-04 用户要求在 6 / 400 / 24 / 110 基础上阻力小一点、
   * 上限加 2–3px：一格 2.5 → 3.7px，快速连滚最多 4.6 → 6.9px，弹回越过原位 0.2 → 0.5px）。
   * `max` 不能大于后端 `BOUNCE_PAD`（src-tauri/src/window.rs）和前端 `PANEL_BOUNCE_PAD`：
   * 回弹动画为“外部”时整个主面板往外弹，超出窗口留的余量会被裁掉。
   */
  "--list-stretch": { max: 9, stiffness: 200, damping: 21, kick: 150 },
} as const;

/** 指针拖出边缘 `d`（px，带方向）时带出的距离：越往外越拉不动，不超过 `max`。 */
const rubber = (d: number, max: number) => (Math.sign(d) * max * Math.abs(d)) / (Math.abs(d) + max * 1.5);

/** 按弹性边界平移；元素须在 `target` 之内（或就是它）。 */
export const STRETCH_CLASS = "translate-x-(--edge-stretch,0px)";
/**
 * 竖直方向的平移（列表、页面滚到头，见 `useOverscrollBounce`）。用另一个变量：CSS 变量会继承，
 * 面板里的滑块没设过 --edge-stretch 时读到的是面板的值，面板回弹时所有滑块会跟着横移。
 */
export const STRETCH_Y_CLASS = "translate-y-(--list-stretch,0px)";

type StretchVar = keyof typeof TUNING;

/** 滑块里让值减小、增大的按键（水平、从左到右），Radix 和原生 range 相同。 */
const DECREASE_KEYS = ["ArrowLeft", "ArrowDown", "PageDown", "Home"];
const INCREASE_KEYS = ["ArrowRight", "ArrowUp", "PageUp", "End"];

/**
 * 给滑块加弹性边界。返回的函数只读 ref，可以放进只注册一次的监听里。
 * 指针换算用按下时的位置，所以平移的元素里可以包含接收指针的元素本身。
 */
export function useElasticEdge(
  target: RefObject<HTMLElement | null>,
  /** 写到哪个变量上：滑块横向（STRETCH_CLASS），滚到头竖向（STRETCH_Y_CLASS）。 */
  stretchVar: StretchVar = "--edge-stretch",
) {
  const on = useSettingsStore((s) => (s.settings?.bounce ?? "inner") !== "off");
  const { max, stiffness, damping, kick: kickSpeed } = TUNING[stretchVar];
  const onRef = useRef(on);
  onRef.current = on;
  const x = useRef(0);
  const v = useRef(0);
  const frame = useRef(0);
  const last = useRef(0);
  /** 拖柄回弹越过两端的距离（px），见 `overshoot`。 */
  const extra = useRef(0);
  /** 按下时接收指针的元素的位置；`null` 为没按着。 */
  const rect = useRef<DOMRect | null>(null);

  const enabled = () => onRef.current && !reducedMotion();
  const paint = () => {
    const d = Math.max(-max, Math.min(max, x.current + rubber(extra.current, max)));
    target.current?.style.setProperty(stretchVar, `${d}px`);
  };
  const tick = (now: number) => {
    // rAF 的时间是这一帧开始的时刻，可能早于发起动画时记下的 performance.now()，第一帧差值为负，弹簧会先往反方向走一步。
    const dt = Math.max(0, Math.min(0.032, (now - last.current) / 1000));
    last.current = now;
    // 分几步积分，和音量滑块的弹簧一样。
    const h = dt / 4;
    for (let i = 0; i < 4; i++) {
      v.current += (-stiffness * x.current - damping * v.current) * h;
      x.current += v.current * h;
    }
    if (Math.abs(x.current) < 0.05 && Math.abs(v.current) < 1) {
      x.current = 0;
      v.current = 0;
    }
    paint();
    frame.current = x.current || v.current ? requestAnimationFrame(tick) : 0;
  };
  const spring = () => {
    if (frame.current || (!x.current && !v.current)) return;
    last.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  };
  /** 往 `dir`（±1）推一下。 */
  const kick = (dir: number) => {
    if (!enabled()) return;
    v.current += dir * kickSpeed * Math.max(0, 1 - (dir * x.current) / max);
    spring();
  };

  /** 松开或丢失指针捕获：弹回。可以重复调用。 */
  const release = () => {
    rect.current = null;
    spring();
  };

  // 卸载时清掉帧号：StrictMode 会卸载再挂载一次，帧号留着的话 spring 以为还在动画中，不再请求帧。
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    [],
  );

  return {
    kick,
    /** 主键按下，开始拖动。 */
    press: (e: PointerEvent) => {
      rect.current = e.currentTarget.getBoundingClientRect();
    },
    /**
     * 拖动中指针移动：拖出边缘时轨道停在对应位置。`inset` 为数值到头时指针离边缘还有多远（px）：
     * Radix 按整个宽度换算，为 0；原生 range 按拖柄中心换算，为拖柄宽度的一半。
     */
    move: (e: PointerEvent, inset = 0) => {
      const r = rect.current;
      if (!r || !enabled()) return;
      // 没收到松开（如原生 range 的拖动被打断）时，悬停不应再带出轨道。
      if (!e.buttons) return release();
      const out = Math.min(0, e.clientX - r.left - inset) + Math.max(0, e.clientX - r.right + inset);
      if (!out && !x.current) return;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      x.current = rubber(out, max);
      v.current = 0;
      paint();
    },
    release,
    /**
     * 拖柄回弹越过两端 `d`（px，带方向，没越过为 0）：轨道跟着往外带，回弹落定后自然归零。
     * 由 src/lib/slider-spring.ts 逐帧调用。
     */
    overshoot: (d: number) => {
      if (d === extra.current) return;
      extra.current = d;
      paint();
    },
    /** 按键时调用：数值已在最小（`atMin`）或最大（`atMax`）还往外按，就推一下。 */
    keyDown: (e: KeyboardEvent, atMin: boolean, atMax: boolean) => {
      if (atMin && DECREASE_KEYS.includes(e.key)) kick(-1);
      else if (atMax && INCREASE_KEYS.includes(e.key)) kick(1);
    },
  };
}

/** 从 `from` 往上到 `root`（不含）之间，有没有还能往 `down` 方向滚动的元素（如页面里嵌套的列表）。 */
function innerCanScroll(from: Element, root: Element, down: boolean): boolean {
  for (let el: Element | null = from; el && el !== root; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight) continue;
    if (down ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
  }
  return false;
}

/**
 * 列表、页面滚到顶或底后还往外滚：`target`（加 STRETCH_Y_CLASS）往外带一下再弹回。
 * 返回的 `onWheel` 放在滚动区上。滑块上的滚轮调音量（已 preventDefault）、里面嵌套的列表还能滚时不算。
 * 设置“回弹动画”为关时不生效；内部 / 外部由调用处选 `target`（滚动区里的内容 / 整个面板）。
 */
export function useOverscrollBounce(target: RefObject<HTMLElement | null>) {
  const edge = useElasticEdge(target, "--list-stretch");
  return (e: WheelEvent<HTMLElement>) => {
    const scroll = e.currentTarget;
    const from = e.target as Element;
    // 从门户（如下拉菜单）冒泡上来的滚轮不在滚动区里。
    if (e.defaultPrevented || e.deltaY === 0 || !scroll.contains(from)) return;
    if (scroll.scrollHeight <= scroll.clientHeight) return;
    const down = e.deltaY > 0;
    if (innerCanScroll(from, scroll, down)) return;
    if (!down && scroll.scrollTop <= 0) edge.kick(1);
    else if (down && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1) edge.kick(-1);
  };
}
