import { useEffect, useRef } from "react";
import { reducedMotion } from "@/lib/motion";

/** 按住时波纹铺满所需时间；松开时补满剩余部分的最长时间；淡出时间（毫秒）。 */
const GROW_MS = 450;
const FINISH_MS = 160;
const FADE_MS = 260;

/**
 * 有自己操作（或自己波纹）的元素：按在上面时外层不显示波纹。
 * 带 `data-ripple-through` 的按钮除外，波纹由外层显示（如分组卡片的展开按钮）。
 */
const OWN_ACTION =
  "button:not([data-ripple-through]), a, input, textarea, select, [role=slider], [data-no-details], [data-ripple]";

/**
 * 按压波纹（Android 风格）：从按下的位置散开、铺满所在元素；按住时停在浅色遮罩，
 * 松开或指针移出元素后淡出。按钮获得焦点时按 Enter / 空格，从中心散开。
 *
 * 放在要显示波纹的元素中，该元素需要 `relative isolate`：波纹在元素背景之上、内容之下，
 * 颜色取元素的文字颜色（样式见 index.css 的 `.ripple`）。
 * 只响应左键；按在元素内另有操作的控件（按钮、滑块、`data-no-details` 区域等）上时不显示。
 * 元素禁用（`disabled` / `aria-disabled`）时不显示。系统开启“减少动画”时不扩散，直接显示遮罩。
 */
export function Ripple({ disabled = false }: { disabled?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const layer = ref.current;
    const owner = layer?.parentElement;
    if (!layer || !owner || disabled) return;
    return attach(owner, layer);
  }, [disabled]);
  return <span ref={ref} aria-hidden className="ripple" />;
}

function attach(owner: HTMLElement, layer: HTMLElement) {
  owner.dataset.ripple = "";
  // 当前这一次按压的结束函数；同时只有一次。
  let release: (() => void) | null = null;
  const unavailable = () => owner.matches(":disabled, [aria-disabled=true]");

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || unavailable()) return;
    if ((e.target as Element).closest(OWN_ACTION) !== owner) return;
    release?.();
    const end = press(layer, e.clientX, e.clientY);
    const onMove = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      const r = owner.getBoundingClientRect();
      // 移出元素即取消，与 Android 一致。
      if (m.clientX < r.left || m.clientX > r.right || m.clientY < r.top || m.clientY > r.bottom) {
        stop();
      }
    };
    const onUp = (u: PointerEvent) => {
      if (u.pointerId === e.pointerId) stop();
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", stop);
      release = null;
      end();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    // 按住时窗口失焦（如被收起）收不到松开事件。
    window.addEventListener("blur", stop);
    release = stop;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat || (e.key !== "Enter" && e.key !== " ") || e.target !== owner || unavailable()) {
      return;
    }
    release?.();
    const end = press(layer, null, null);
    const onKeyUp = (u: KeyboardEvent) => {
      if (u.key === e.key) stop();
    };
    const stop = () => {
      owner.removeEventListener("keyup", onKeyUp);
      owner.removeEventListener("blur", stop);
      release = null;
      end();
    };
    owner.addEventListener("keyup", onKeyUp);
    owner.addEventListener("blur", stop);
    release = stop;
  };

  owner.addEventListener("pointerdown", onPointerDown);
  owner.addEventListener("keydown", onKeyDown);
  return () => {
    release?.();
    owner.removeEventListener("pointerdown", onPointerDown);
    owner.removeEventListener("keydown", onKeyDown);
    delete owner.dataset.ripple;
  };
}

/** 在 (x, y)（视口坐标，`null` 为中心）开始一个波纹，返回松开时调用的函数。 */
function press(layer: HTMLElement, x: number | null, y: number | null): () => void {
  const r = layer.getBoundingClientRect();
  const cx = x === null ? r.width / 2 : x - r.left;
  const cy = y === null ? r.height / 2 : y - r.top;
  // 半径到最远的角，铺满时正好盖住整个元素。
  const radius = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy));
  const wave = document.createElement("span");
  wave.className = "ripple-wave";
  Object.assign(wave.style, {
    width: `${radius * 2}px`,
    height: `${radius * 2}px`,
    left: `${cx - radius}px`,
    top: `${cy - radius}px`,
  });
  layer.append(wave);

  const reduced = reducedMotion();
  const grow = wave.animate([{ transform: "scale(0.15)" }, { transform: "scale(1)" }], {
    duration: reduced ? 0 : GROW_MS,
    easing: "cubic-bezier(0.2, 0, 0, 1)",
    fill: "forwards",
  });

  return () => {
    // 快速点击时波纹还没铺满：加快补满，再淡出。
    const remaining = GROW_MS - Number(grow.currentTime ?? GROW_MS);
    if (!reduced && remaining > FINISH_MS) grow.updatePlaybackRate(remaining / FINISH_MS);
    void grow.finished
      .then(
        () =>
          wave.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: "forwards" })
            .finished,
      )
      .catch(() => {})
      .then(() => wave.remove());
  };
}
