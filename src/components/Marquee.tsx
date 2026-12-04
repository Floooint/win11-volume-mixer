import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSettingsStore } from "@/stores/settings";

/** 跑马灯每秒滚动的距离（px）。 */
const MARQUEE_SPEED = 20;
/** 开头、末尾各停多久（秒）。 */
const MARQUEE_PAUSE = 3;
/** 末尾淡出、回到开头淡入各用多久（秒）。 */
const MARQUEE_FADE = 0.85;

/**
 * 一行放不下时不换行，向左滚动显示全部文字（跑马灯）：开头停 MARQUEE_PAUSE 秒，滚到末尾停 MARQUEE_PAUSE 秒，淡出后回到开头再淡入；
 * 放得下时就是普通文字。动效减弱或关闭时不滚动，截断为省略号（见 index.css 的 .marquee）。
 * 所有放不下要滚动的文字（设置项标题、设置页左侧页面名、分组说明）都用这个组件。
 */
export function Marquee({ children }: { children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  /** 文字比可用宽度多出多少 px，0 为放得下。 */
  const [shift, setShift] = useState(0);
  // 改“界面动效”时重新判断要不要滚动。
  const motion = useSettingsStore((s) => s.settings?.motion);
  useLayoutEffect(() => {
    const update = () => setShift(Math.max(0, text.current!.offsetWidth - box.current!.clientWidth));
    const observer = new ResizeObserver(update);
    observer.observe(box.current!);
    observer.observe(text.current!);
    return () => observer.disconnect();
  }, []);
  // 停顿按秒固定、滚动按速度算，CSS 关键帧只能按比例分配时间，所以用 Web Animations。
  useEffect(() => {
    // 不用 reducedMotion()：子组件的 effect 先于 App 给 html 加 data-motion 执行，那时读到的还是旧值。
    const off =
      (motion ?? "full") !== "full" || matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  }, [shift, motion]);
  return (
    <span ref={box} className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
      <span ref={text} className={shift ? "marquee" : "inline-block"}>
        {children}
      </span>
    </span>
  );
}
