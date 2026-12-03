import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { reducedMotion } from "@/lib/motion";
import { useSettingsStore } from "@/stores/settings";

/*
 * 弹性边界：滑块到头后还往外拖、滚滚轮或按方向键时，看得见的轨道和拖柄整体往外带出一点，
 * 松开后弹回。带出的距离（px）写到 `target` 元素的 --edge-stretch 上，要平移的元素加 STRETCH_CLASS。
 * 随设置“回弹动画”开关，界面动效为减弱或关闭时不生效。
 */

/** 最多带出多少 px。主面板滑块旁边紧挨着静音按钮，所以上限很小。 */
const STRETCH_MAX = 6;
/** 弹回 0 的弹簧，略欠阻尼。 */
const STRETCH_SPRING = { stiffness: 400, damping: 24 };
/** 滚轮、方向键到头时每次推一下的速度（px/s），单次约带出 3px，越靠近上限推得越少。 */
const STRETCH_KICK = 110;

/** 指针拖出边缘 `d`（px，带方向）时带出的距离：越往外越拉不动，不超过 STRETCH_MAX。 */
const rubber = (d: number) => (Math.sign(d) * STRETCH_MAX * Math.abs(d)) / (Math.abs(d) + STRETCH_MAX * 1.5);

/** 按弹性边界平移；元素须在 `target` 之内（或就是它）。 */
export const STRETCH_CLASS = "translate-x-(--edge-stretch,0px)";
/**
 * 竖直方向的平移（主面板列表滚到头）。用另一个变量：CSS 变量会继承，面板里的滑块没设过
 * --edge-stretch 时读到的是面板的值，面板回弹时所有滑块会跟着横移。
 */
export const STRETCH_Y_CLASS = "translate-y-(--list-stretch,0px)";

/** 各开关对应的 CSS 变量，与 STRETCH_CLASS、STRETCH_Y_CLASS 一致。 */
const STRETCH_VAR = { sliderBounce: "--edge-stretch", listBounce: "--list-stretch" } as const;

/** 滑块里让值减小、增大的按键（水平、从左到右），Radix 和原生 range 相同。 */
const DECREASE_KEYS = ["ArrowLeft", "ArrowDown", "PageDown", "Home"];
const INCREASE_KEYS = ["ArrowRight", "ArrowUp", "PageUp", "End"];

/**
 * 给滑块加弹性边界。返回的函数只读 ref，可以放进只注册一次的监听里。
 * 指针换算用按下时的位置，所以平移的元素里可以包含接收指针的元素本身。
 */
export function useElasticEdge(
  target: RefObject<HTMLElement | null>,
  /** 随哪个设置开关：滑块用“回弹动画”，主面板列表用“列表滚到头回弹”。 */
  setting: "sliderBounce" | "listBounce" = "sliderBounce",
) {
  const on = useSettingsStore((s) => s.settings?.[setting] ?? true);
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
    const d = Math.max(-STRETCH_MAX, Math.min(STRETCH_MAX, x.current + rubber(extra.current)));
    target.current?.style.setProperty(STRETCH_VAR[setting], `${d}px`);
  };
  const tick = (now: number) => {
    const dt = Math.min(0.032, (now - last.current) / 1000);
    last.current = now;
    const { stiffness, damping } = STRETCH_SPRING;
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
    v.current += dir * STRETCH_KICK * Math.max(0, 1 - (dir * x.current) / STRETCH_MAX);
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
      x.current = rubber(out);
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
