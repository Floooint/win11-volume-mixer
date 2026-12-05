import { type RefObject, useEffect } from "react";
import { commands, events, type PanelAnchor } from "@/bindings";
import { reducedMotion } from "@/lib/motion";

/** 面板高度的过渡，与列表动画（MainPage 的 `LIST_TRANSITION`）、`Expand` 的展开动画一致。 */
const PANEL_TRANSITION_MS = 180;
const PANEL_TRANSITION = `height ${PANEL_TRANSITION_MS}ms cubic-bezier(0.33, 1, 0.68, 1)`;

/** 内容只矮了不到这么多（px）时不缩小面板，免得布局取整误差让面板高度来回跳，见 `measure`。 */
const SHRINK_TOLERANCE = 0.5;

/**
 * 面板上下各留出的透明余量（px），回弹动画为“外部”时列表滚到头面板往外回弹不被窗口裁掉。
 * 与后端 `BOUNCE_PAD`（src-tauri/src/window.rs）一致：只在“外部”时窗口比面板最大高度高出两段余量。
 * 不能小于列表回弹最多带出的距离（src/lib/elastic.ts 的 `TUNING`）。
 */
export const PANEL_BOUNCE_PAD = 11;

/** 当前页面的 `announceHeightAnimation` 处理函数（同一时间只有一个页面使用本 hook）。 */
let announceHandler: ((delta: number, durationMs: number) => void) | null = null;

/**
 * 内容即将以动画改变高度（如展开 / 折叠分组）时调用，`delta` 为高度变化量（px）。
 * 立即按最终高度调整面板（或窗口），它的过渡与内容动画同时进行（两者时长、曲线相同）；
 * 否则每帧的高度变化都会重新发起过渡，面板一直被打断、落后于内容。
 */
export function announceHeightAnimation(delta: number, durationMs: number) {
  announceHandler?.(delta, durationMs);
}

/**
 * 让面板高度跟随内容：面板高度 = 固定部分 + 滚动区内容的完整高度，后端限制在屏幕的 4/5 以内，
 * 超出时滚动区出现滚动条。窗口固定为最大高度，面板贴着窗口底边或顶边（由后端决定，见
 * src-tauri/src/window.rs 的 `fit_height`），这里用 CSS 过渡改变面板高度，
 * 后端只调整窗口的可见区域（面板以外透明、点击穿透）。窗口不动，总音量置底时也不会跟着跳。
 * 变高时等后端扩大可见区域后再开始过渡，否则面板刚长出的部分会被裁掉；变矮时立即过渡，后端稍后缩小。
 * 高度变化期间面板可能暂时比内容矮，因此隐藏滚动条，结束后恢复。
 *
 * @param rootRef    面板（`data-panel`），它的父元素占满窗口，用来把面板放到底部或顶部
 * @param scrollRef  可滚动区域（`flex-1 min-h-0 overflow-y-auto`）
 * @param contentRef 滚动区内唯一的内容容器（内边距放在它上面），其高度即内容完整高度
 */
export function useFitWindowHeight(
  rootRef: RefObject<HTMLElement | null>,
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const root = rootRef.current;
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!root || !scroll || !content) return;
    const container = root.parentElement;

    let frame = 0;
    let lastSent = 0;
    /** 面板贴着的边。第一次调整前不知道，先占满窗口（此时窗口还没显示）。 */
    let anchor: PanelAnchor = "fill";
    let resizeEnd: ReturnType<typeof setTimeout> | undefined;
    const endResize = () => {
      clearTimeout(resizeEnd);
      scroll.style.overflowY = "";
    };
    const hideScrollbarFor = (ms: number) => {
      clearTimeout(resizeEnd);
      scroll.style.overflowY = "hidden";
      if (ms > 0) resizeEnd = setTimeout(endResize, ms);
      else endResize();
    };
    /** 面板模式下设置面板高度；`animate` 为 false 时直接设置（第一次调整、切换方式时）。 */
    const setPanelHeight = (height: number, animate: boolean) => {
      const reduced = reducedMotion();
      root.style.transition = animate && !reduced ? PANEL_TRANSITION : "";
      root.style.height = `${height}px`;
    };
    const applyAnchor = (next: PanelAnchor) => {
      anchor = next;
      if (container) container.style.justifyContent = next === "top" ? "flex-start" : "flex-end";
    };
    // 必须用带小数的尺寸：clientHeight 各自取整后相减，固定部分会随面板高度差 1 px，
    // 调整后测得的高度又变回原值，面板在两个高度之间来回跳动。
    const contentHeight = () =>
      root.getBoundingClientRect().height -
      scroll.getBoundingClientRect().height +
      content.getBoundingClientRect().height;
    // 内容高度动画期间不逐帧测量，结束后再测一次校正。
    let holdUntil = 0;
    let holdEnd: ReturnType<typeof setTimeout> | undefined;

    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (performance.now() < holdUntil) return;
        const content = contentHeight();
        let height = Math.ceil(content);
        // 布局按 1/64 px 取整：字号缩放后固定部分高度带小数，面板高度变 1 px，量到的内容高度可能刚好
        // 越过整数，取整结果在两个值之间来回跳，面板一直上下抖（字号 120% 时实测 764 ↔ 765）。
        // 只比上次矮 1 px 且差得不多时不变矮；变高照常，内容不会被裁掉，最多多留 1 px。
        if (height === lastSent - 1 && content > height - SHRINK_TOLERANCE) height = lastSent;
        send(height);
      });
    };
    const send = (height: number) => {
      if (height === lastSent) return;
      const previous = lastSent;
      lastSent = height;
      const panelMode = anchor !== "fill";
      // 面板模式下变矮：立即在页面里收起，后端等收起结束后再缩小可见区域。
      const shrinking = panelMode && previous > 0 && height < previous;
      if (shrinking) {
        setPanelHeight(height, true);
        hideScrollbarFor(PANEL_TRANSITION_MS);
      }
      void commands.fitWindowHeight(height).then(
        (fit) => {
          // 期间又发起了新的调整时，由新的调整负责。
          if (lastSent !== height) return;
          // 后端还没能调整（如读不到显示器）：面板仍占满窗口。
          if (fit.anchor === "fill") return;
          const changed = anchor !== fit.anchor;
          if (changed) applyAnchor(fit.anchor);
          if (changed || !shrinking) {
            // 变高：后端已扩大可见区域，现在开始过渡。第一次调整、切换方式时直接设置。
            const animate = !changed && previous > 0;
            setPanelHeight(height, animate);
            hideScrollbarFor(animate ? PANEL_TRANSITION_MS : 0);
          }
        },
        // 调整失败时也要恢复滚动条，并允许之后再次发送同一高度。
        () => {
          if (lastSent === height) lastSent = 0;
          endResize();
        },
      );
    };
    announceHandler = (delta, durationMs) => {
      holdUntil = performance.now() + durationMs;
      send(Math.ceil(contentHeight() + delta));
      clearTimeout(holdEnd);
      holdEnd = setTimeout(measure, durationMs + 20);
    };

    // 内容变化（应用增减）、面板尺寸变化，以及固定部分高度变化（如首次运行的询问关闭，
    // 此时只有滚动区变高，面板和内容都不变）都需要重新测量。
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    observer.observe(root);
    observer.observe(scroll);
    measure();

    // 打开窗口时任务栏已移到另一边：后端已按上次的高度调整好窗口，这里把面板移到另一条边。
    const unlisten = events.windowPanelAnchor.listen((e) => {
      if (e.payload.anchor === "fill" || e.payload.anchor === anchor) return;
      applyAnchor(e.payload.anchor);
      if (lastSent > 0) setPanelHeight(lastSent, false);
    });

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(holdEnd);
      observer.disconnect();
      void unlisten.then((fn) => fn());
      announceHandler = null;
      endResize();
    };
  }, [rootRef, scrollRef, contentRef]);
}
