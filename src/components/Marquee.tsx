import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";

/** 跑马灯每秒滚动的距离（px）。 */
const MARQUEE_SPEED = 25;

/**
 * 一行放不下时不换行，向左滚动显示全部文字（跑马灯），滚到最后停一会儿再直接跳回开头；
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
        // 滚动占一轮的 60%，其余时间停在开头和末尾。
        style={
          shift
            ? ({
                "--marquee-shift": `-${shift}px`,
                "--marquee-duration": `${shift / MARQUEE_SPEED / 0.6}s`,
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
