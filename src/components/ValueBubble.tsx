import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** 气泡贴住的两个锚点名：滑块根元素（气泡左右不超出它）和看得见的拖柄（气泡在它正上方）。 */
export type BubbleAnchors = { range: string; thumb: string };

/** 为一个滑块生成锚点名（CSS 锚点定位要求以 `--` 开头的标识符）。 */
export function useBubbleAnchors(): BubbleAnchors {
  const id = useId().replace(/[^\w-]/g, "");
  return { range: `--bubble-range-${id}`, thumb: `--bubble-thumb-${id}` };
}

/** 把元素设为锚点，见 `ValueBubble`。React 的样式类型里还没有 anchor-name。 */
export const anchorStyle = (name: string, style?: CSSProperties) =>
  ({ ...style, anchorName: name }) as CSSProperties;

/**
 * 拖柄正上方的数字气泡（不显示应用名称时代替音量条后面的数字，条可以伸到最右端）。
 * 放在最上层（popover），不会被滚动列表、折叠的分组裁掉；用 CSS 锚点定位贴住拖柄，拖柄回弹时也跟着走，
 * 到两端时不超出滑块的左右范围，上方到面板顶边放不下时翻到拖柄下方。只用来看，不能点。
 * 什么时候显示见 src/index.css 的 [data-value-bubble]。
 */
export function ValueBubble({
  kind,
  anchors,
  children,
}: {
  /** 音量条还是增幅 / 减小条：同一行里两种气泡不同时显示。 */
  kind: "volume" | "amp";
  anchors: BubbleAnchors;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  // 一直打开，显示与否只改透明度（见 index.css），悬停时不用再经过 React。
  useLayoutEffect(() => ref.current?.showPopover(), []);
  return (
    <span
      ref={ref}
      popover="manual"
      aria-hidden
      data-value-bubble={kind}
      style={
        {
          positionAnchor: anchors.thumb,
          // 上下范围：面板顶边到拖柄上方 4px，贴底边放；放不下时上下翻转，见 index.css。
          top: "anchor(--panel top)",
          left: `anchor(${anchors.range} left)`,
          right: `anchor(${anchors.range} right)`,
          bottom: "calc(anchor(top) + 4px)",
        } as CSSProperties
      }
      className={cn(
        "rounded-md border border-border bg-popover px-1.5 py-0.5",
        "text-xs whitespace-nowrap tabular-nums text-popover-foreground shadow-md",
      )}
    >
      {children}
    </span>
  );
}
