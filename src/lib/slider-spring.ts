import { type RefObject, useEffect, useRef } from "react";
import type { useElasticEdge } from "@/lib/elastic";
import { reducedMotion } from "@/lib/motion";
import { useSettingsStore } from "@/stores/settings";

/** 欠阻尼弹簧（刚度、阻尼），越过一点再落定。 */
const SPRINGS = {
  /** 点击轨道：越过约 12%，约 0.6 秒落定。 */
  bounce: { stiffness: 320, damping: 20 },
  /**
   * 滚轮：更硬，单格约 0.3 秒落定；连续滚动时平滑跟上，停下时按当时的速度越过一点再弹回。
   * 每格只有 2%，回弹幅度自然较小。
   */
  wheel: { stiffness: 700, damping: 18 },
};

export type SpringKind = keyof typeof SPRINGS;

/**
 * 拖动、滚轮或回弹中途值又变化时：拖柄与目标之间剩下的距离按这个时间常数（秒）指数收拢。
 * 拖柄跟着目标一起移动，只有剩下的差距慢慢消失，所以从回弹接手时不会顿一下，拖动时也不落后。
 */
const CATCH_UP_S = 0.06;

/**
 * 滑块看得见的拖柄位置（0–1），逐帧写到 `root` 的 `cssVar` 上，不经过 React。使用处读取时
 * 用 clamp() 限制在 0–1，到两端时拖柄贴住轨道停下；越过两端的部分交给弹性边界（`edge`），
 * 整条轨道往外带一下，不会硬生生顶在边上。随设置“回弹动画”，界面动效为减弱或关闭时不回弹。
 */
export function useSliderSpring(
  root: RefObject<HTMLElement | null>,
  cssVar: string,
  initial: number,
  edge: ReturnType<typeof useElasticEdge>,
) {
  const on = useSettingsStore((s) => (s.settings?.bounce ?? "inner") !== "off");
  const shown = useRef(initial);
  const speed = useRef(0);
  const target = useRef(initial);
  /** 动画方式，`null` 为没在动画中。 */
  const motion = useRef<SpringKind | "catchUp" | null>(null);
  const frame = useRef(0);
  const lastFrame = useRef(0);
  /** 上一帧的目标值：收拢时只缩小上一帧留下的偏移，目标的移动直接带上拖柄。 */
  const lastTarget = useRef(initial);

  const paint = (p: number) => {
    const el = root.current;
    if (!el) return;
    el.style.setProperty(cssVar, String(p));
    // 只在越过两端时读宽度：刚写过样式就读 clientWidth 会强制同步重排，拖动和回弹时每帧都要付一次。
    const over = p - Math.min(1, Math.max(0, p));
    edge.overshoot(over ? over * el.clientWidth : 0);
  };
  const tick = (now: number) => {
    // rAF 的时间是这一帧开始的时刻，可能早于发起动画时记下的 performance.now()，第一帧差值为负：弹簧会先往反方向走一步，收拢时剩下的差距反而变大。
    const dt = Math.max(0, Math.min(0.032, (now - lastFrame.current) / 1000));
    lastFrame.current = now;
    const to = target.current;
    let x = shown.current;
    let v = speed.current;
    if (motion.current !== "catchUp" && motion.current) {
      const { stiffness, damping } = SPRINGS[motion.current];
      // 分几步积分，刚度较大时也稳定。
      const h = dt / 4;
      for (let i = 0; i < 4; i++) {
        v += (-stiffness * (x - to) - damping * v) * h;
        x += v * h;
      }
    } else {
      const next = to + (x - lastTarget.current) * Math.exp(-dt / CATCH_UP_S);
      v = dt > 0 ? (next - x) / dt : 0;
      x = next;
    }
    lastTarget.current = to;
    if (Math.abs(x - to) < 0.001 && Math.abs(v) < 0.01) {
      x = to;
      v = 0;
      motion.current = null;
    }
    shown.current = x;
    speed.current = v;
    paint(x);
    if (motion.current) frame.current = requestAnimationFrame(tick);
  };
  const start = (kind: SpringKind | "catchUp") => {
    if (!motion.current) {
      lastFrame.current = performance.now();
      lastTarget.current = shown.current;
      frame.current = requestAnimationFrame(tick);
    }
    motion.current = kind;
  };

  // 卸载时停下并清掉状态：StrictMode 会卸载再挂载一次，状态留着的话 start 以为还在动画中，不再请求帧。
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      motion.current = null;
    },
    [],
  );

  return {
    /**
     * 拖柄移向 `p`。`kind` 为弹簧时带回弹过去；为 `null`（拖动、键盘、外部同步）时，
     * 正在动画中就收拢过去，否则直接跳到。须在绘制前调用（useLayoutEffect），第一次显示时才不闪。
     */
    to: (p: number, kind: SpringKind | null) => {
      target.current = p;
      // 已经在目标上（如第一次显示）：直接画，不等下一帧。
      if (p === shown.current && !motion.current) paint(p);
      else if (kind && on && !reducedMotion()) start(kind);
      else if (motion.current) start("catchUp");
      else {
        shown.current = p;
        paint(p);
      }
    },
    /**
     * 拖动中拖柄跟着指针的连续位置 `p` 走，不等数值按步长取整，否则拖柄一格一格地跳。
     * `join` 为开始跟随或松手落到取整后的值：拖柄从当前位置收拢过去，不跳。
     */
    track: (p: number, join = false) => {
      target.current = p;
      if (reducedMotion()) {
        cancelAnimationFrame(frame.current);
        motion.current = null;
        shown.current = p;
        paint(p);
        return;
      }
      start("catchUp");
      // 收拢的是“拖柄 − 上一帧目标”，把上一帧目标设为新目标，剩下的差距才慢慢消失。
      if (join) lastTarget.current = p;
    },
  };
}
