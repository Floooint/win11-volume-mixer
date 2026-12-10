import { type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Tooltip } from "@/components/Tooltip";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";

/** 跑马灯每秒滚动的距离（px）。 */
const MARQUEE_SPEED = 20;
/** 开头、末尾各停多久（秒）。 */
const MARQUEE_PAUSE = 3;
/** 末尾淡出、回到开头淡入各用多久（秒）。 */
const MARQUEE_FADE = 0.85;

type OverflowTextProps = Omit<ComponentProps<"span">, "title" | "ref"> & {
  /** 悬停时显示的完整内容，默认为 `children`。为 `null` 时不显示（外层已有含全名的提示，或悬停不到）。 */
  title?: ReactNode;
  /** 为 `false` 时放得下也显示 `title`（如重命名后显示原名）。 */
  onlyWhenTruncated?: boolean;
};

/**
 * 单行文字，放不下时按“外观 › 文本溢出”显示：
 * - 跑马灯：向左滚动显示全部文字，开头停 MARQUEE_PAUSE 秒，滚到末尾停 MARQUEE_PAUSE 秒，淡出后回到开头再淡入；
 *   动效减弱或关闭时不滚动，截断为省略号（见 index.css 的 .marquee）。
 * - 省略号：截断，末尾显示“…”。
 * 两种方式下悬停都显示全文。放得下时就是普通文字。所有一行放不下的文字都用这个组件。
 *
 * 其余属性给外层元素（如 `role`、`data-tauri-drag-region`）；文字本身不接收指针事件，悬停、点击都落在外层上。
 */
export function OverflowText({
  children,
  title = children,
  onlyWhenTruncated = true,
  className,
  ...props
}: OverflowTextProps) {
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  /** 文字比可用宽度多出多少 px，0 为放得下。 */
  const [shift, setShift] = useState(0);
  // 改“界面动效”“文本溢出”时重新判断要不要滚动。
  const motion = useSettingsStore((s) => s.settings?.motion);
  const marquee = (useSettingsStore((s) => s.settings?.textOverflow) ?? "marquee") === "marquee";
  // 提示内容在空与非空之间变化时，Tooltip 会套上或去掉外层，元素随之重建，要重新观察。
  const tooltip = title !== null && title !== undefined && title !== "";
  useLayoutEffect(() => {
    const update = () => setShift(Math.max(0, text.current!.offsetWidth - box.current!.clientWidth));
    const observer = new ResizeObserver(update);
    observer.observe(box.current!);
    observer.observe(text.current!);
    return () => observer.disconnect();
  }, [tooltip]);
  // 停顿按秒固定、滚动按速度算，CSS 关键帧只能按比例分配时间，所以用 Web Animations。
  useEffect(() => {
    // 不用 reducedMotion()：子组件的 effect 先于 App 给 html 加 data-motion 执行，那时读到的还是旧值。
    const off =
      !marquee ||
      (motion ?? "full") !== "full" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!shift || off) return;
    const scroll = shift / MARQUEE_SPEED;
    const total = MARQUEE_PAUSE * 2 + scroll + MARQUEE_FADE * 2;
    const at = (t: number) => t / total;
    const start = "translateX(0)";
    const end = `translateX(-${shift}px)`;
    const fadedOut = at(MARQUEE_PAUSE * 2 + scroll + MARQUEE_FADE);
    const animation = text.current!.animate(
      [
        { offset: 0, transform: start, opacity: 1 },
        { offset: at(MARQUEE_PAUSE), transform: start, opacity: 1, easing: "ease-in-out" },
        { offset: at(MARQUEE_PAUSE + scroll), transform: end, opacity: 1 },
        { offset: at(MARQUEE_PAUSE * 2 + scroll), transform: end, opacity: 1 },
        { offset: fadedOut, transform: end, opacity: 0 },
        // 看不见时回到开头，不往回滚，也不闪一下。
        { offset: fadedOut, transform: start, opacity: 0 },
        { offset: 1, transform: start, opacity: 1 },
      ],
      { duration: total * 1000, iterations: Infinity },
    );
    return () => animation.cancel();
  }, [shift, motion, marquee, tooltip]);
  // 滚动中外层的 scrollWidth 随位移变化，按文字本身的宽度判断是否放不下。
  const truncated = () =>
    !!text.current && !!box.current && text.current.offsetWidth > box.current.clientWidth;
  return (
    <Tooltip content={title} onlyWhenTruncated={onlyWhenTruncated && truncated}>
      <span
        ref={box}
        {...props}
        // 右键“复制文字”认这个标记：文字层不接收指针事件，右键落在这一层（见 src/lib/context-menu.ts）。
        data-overflow-text
        className={cn("block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap", className)}
      >
        {/* 放不下时：跑马灯为 inline-block 才能位移；省略号为 inline，末尾才会显示“…”。 */}
        <span
          ref={text}
          className={cn("pointer-events-none", !shift ? "inline-block" : marquee && "marquee")}
        >
          {children}
        </span>
      </span>
    </Tooltip>
  );
}
