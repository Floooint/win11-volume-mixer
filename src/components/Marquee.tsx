import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";

/** 跑马灯每秒滚动的距离（px）。 */
const MARQUEE_SPEED = 25;

/**
 * 一行放不下时不换行，向左滚动显示全部文字（跑马灯），滚到最后停一会儿，淡出后回到开头再淡入；
 * 放得下时就是普通文字。动效减弱或关闭时不滚动，截断为省略号（见 index.css 的 .marquee）。
 */
export function Marquee({ children }: { children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  /** 文字比可用宽度多出多少 px，0 为放得下。 */
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const update = () => setShift(Math.max(0, text.current!.offsetWidth - box.current!.clientWidth));
    const observer = new ResizeObserver(update);
    observer.observe(box.current!);
    observer.observe(text.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={box} className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
      <span
        ref={text}
        // 滚动占一轮的 55%，其余时间停在开头、末尾和淡出淡入（见 index.css 的 @keyframes marquee）。
        style={
          shift
            ? ({
                "--marquee-shift": `-${shift}px`,
                "--marquee-duration": `${shift / MARQUEE_SPEED / 0.55}s`,
              } as CSSProperties)
            : undefined
        }
        className={shift ? "marquee" : "inline-block"}
      >
        {children}
      </span>
    </span>
  );
}
