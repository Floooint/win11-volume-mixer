/** 指针离滚动区右边缘多近（px，含 8px 宽的滚动条）时算靠近。 */
const NEAR_PX = 20;

/**
 * 鼠标靠近可滚动区域（.scroll-area）右侧的滚动条时给它加 data-scrollbar-near，滚动条带动画变宽，
 * 离开后变回细条（见 src/index.css）。嵌套的滚动区各自判断。每个窗口装一次。
 */
export function installScrollbarHover() {
  let near: Element[] = [];
  const mark = (next: Element[]) => {
    for (const el of near) if (!next.includes(el)) el.removeAttribute("data-scrollbar-near");
    for (const el of next) el.setAttribute("data-scrollbar-near", "");
    near = next;
  };
  window.addEventListener(
    "pointermove",
    (e) => {
      const next: Element[] = [];
      const from = e.target instanceof Element ? e.target : null;
      for (
        let el = from?.closest(".scroll-area");
        el;
        el = el.parentElement?.closest(".scroll-area")
      ) {
        // 内容没超出时没有滑块，不用判断。
        if (el.scrollHeight <= el.clientHeight) continue;
        const r = el.getBoundingClientRect();
        if (e.clientX >= r.right - NEAR_PX && e.clientY >= r.top && e.clientY <= r.bottom) {
          next.push(el);
        }
      }
      if (next.length || near.length) mark(next);
    },
    { passive: true },
  );
  // 移出窗口时收回。
  document.documentElement.addEventListener("pointerleave", () => mark([]));
}
