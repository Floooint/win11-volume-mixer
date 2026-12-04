import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type Ref,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

type TooltipProps = Omit<
  ComponentProps<typeof TooltipPrimitive.Trigger>,
  "content" | "children"
> & {
  /** 提示内容；可用 `\n` 换行。为空时只渲染子元素。 */
  content: ReactNode;
  side?: ComponentProps<typeof TooltipPrimitive.Content>["side"];
  /**
   * 只在触发元素的文字被截断（`truncate`）时显示，用于显示完整名称。
   * 传函数时由它判断是否截断（如跑马灯滚动中，触发元素的 `scrollWidth` 会随位移变化）。
   */
  onlyWhenTruncated?: boolean | (() => boolean);
  /**
   * 鼠标可以移到提示上（设置项的问号说明）。默认不行：鼠标移出触发元素就关闭，提示也不接收鼠标，
   * 不会挡住旁边的按钮（按钮名称、截断文字的全文）。
   */
  hoverable?: boolean;
  /** 触发元素，须能接收 ref 和事件（DOM 元素或转发它们的组件）。 */
  children: ReactElement;
};

/**
 * 悬停或聚焦时显示的提示，替代原生 `title`（样式与窗口一致，窄窗口中也不会被裁切）。
 * 需要外层有 `TooltipPrimitive.Provider`（见 App 和 main.tsx 中的详情浮窗）。
 *
 * 其余属性转给触发元素：可作为 Slot 的子元素（如 `AnimateIcon asChild` 内），
 * 外层传入的事件与子元素自身的事件由 Radix 合并，不会互相覆盖。
 */
export function Tooltip({
  content,
  side = "top",
  onlyWhenTruncated = false,
  hoverable = false,
  children,
  ref,
  ...props
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  if (content === null || content === undefined || content === "") return children;

  const setRef = (node: HTMLButtonElement | null) => {
    trigger.current = node;
    assignRef(ref, node);
  };
  // 文字没被截断时完整内容已经可见，不打开。
  const truncated = () => {
    if (typeof onlyWhenTruncated === "function") return onlyWhenTruncated();
    const el = trigger.current;
    return !!el && el.scrollWidth > el.clientWidth;
  };
  // Radix 在触发元素获得焦点时打开提示。窗口重新获得焦点时（如设置窗口打开时从托盘收起再打开），
  // 浏览器会对之前点击过的按钮再次派发 focus，此时既不是键盘聚焦也没有悬停，不打开。
  const focusedByMouse = () => {
    const el = trigger.current;
    return !!el && el.matches(":focus") && !el.matches(":focus-visible") && !el.matches(":hover");
  };

  return (
    <TooltipPrimitive.Root
      open={open}
      disableHoverableContent={!hoverable}
      onOpenChange={(next) =>
        setOpen(next && !focusedByMouse() && (!onlyWhenTruncated || truncated()))
      }
    >
      <TooltipPrimitive.Trigger asChild ref={setRef} {...props}>
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={4}
          data-passive={!hoverable || undefined}
          collisionPadding={8}
          // 主窗口里面板以外的部分不显示（见 MainPage），提示要留在面板内，放不下时翻到另一侧。
          collisionBoundary={document.querySelector<HTMLElement>("[data-panel]") ?? undefined}
          className={cn(
            "z-50 max-w-[min(18rem,calc(100vw-16px))] rounded-md border border-border bg-popover px-2.5 py-1.5",
            "text-xs wrap-break-word whitespace-pre-line text-popover-foreground shadow-md animate-pop-in",
          )}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

function assignRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}
