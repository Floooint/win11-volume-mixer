import * as SliderPrimitive from "@radix-ui/react-slider";
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PILL_THUMB_LOOK } from "@/components/SettingControls";
import { anchorStyle, useBubbleAnchors, ValueBubble } from "@/components/ValueBubble";
import { STRETCH_CLASS, useElasticEdge } from "@/lib/elastic";
import { useSliderSpring } from "@/lib/slider-spring";
import { cn } from "@/lib/utils";
import { reducedMotion } from "@/lib/motion";
import { useSettingsStore } from "@/stores/settings";

/**
 * 拖动时向后端发送的最小间隔：不必每次指针移动都发一条命令。后端音频线程对同一目标积压的音量请求
 * 也只执行最后一个，其余直接回复成功。
 */
const SEND_INTERVAL_MS = 30;

/** 滚轮每格调整的音量（0–1），与系统音量面板一致为 2%。 */
const WHEEL_STEP = 0.02;

/** 滚轮停止多久后视为一次调节结束。 */
const WHEEL_END_MS = 250;

/**
 * 看得见的拖柄和填充所在的位置（0–1），由弹簧（src/lib/slider-spring.ts）逐帧写到滑块根元素的
 * --vol-p 上。回弹越界的部分截掉，拖柄贴住轨道停下，越过的距离改由弹性边界把整条轨道往外带。
 */
const SHOWN_P = "clamp(0, var(--vol-p), 1)";

/** 拖柄中心的横坐标：拖柄宽 `w`，不超出轨道，与 Radix 对拖柄的定位一致（同设置页的 `pillAt`）。 */
export const thumbX = (w: string) => `calc(${w} / 2 + ${SHOWN_P} * (100% - ${w}))`;

/** 经典样式的拖柄直径（size-4），改动时同步修改。 */
const CLASSIC_THUMB = "16px";

/** 胶囊样式的拖柄宽度，随轨道粗细变化，见 src/index.css。 */
const CAPSULE_THUMB = "var(--capsule-thumb)";

/**
 * 按住拖柄的手感（设置“按住变形”，开着时根元素才带 data-drag）：按下时很快缩小一点，
 * 松手时按回弹曲线放大，略微越过原大小再落回，像按下又松开一颗按钮。只缩放，不变宽，不会越出轨道。
 */
export const PRESS_LOOK = cn(
  "motion-safe:transition-[scale] motion-safe:duration-[400ms] ease-[cubic-bezier(0.3,1.6,0.5,1)]",
  "group-data-drag:scale-86 group-data-drag:duration-100 group-data-drag:ease-out",
);

/** 按下后指针移动超过这个距离（px）算拖动：拖柄改为紧跟指针，不再回弹。 */
export const DRAG_SLOP = 3;

/** 外部值变化超过这个量（0–1）时滑过去，见 `VolumeSlider` 中的同步。 */
const GLIDE_MIN = 0.05;
/** 滑过去的时长，与主窗口高度变化的时长相近。 */
const GLIDE_MS = 220;

/**
 * 只有主键（左键、触摸、笔）能拖动滑块，避免想用右键打开菜单时误调数值。
 * 在滑块的 `onPointerDown` 中调用：非主键时 `preventDefault()`，
 * Radix 据此跳过自身的拖动处理；右键菜单不受影响。返回是否已忽略。
 */
export function ignoreNonPrimary(e: PointerEvent): boolean {
  if (e.button === 0) return false;
  e.preventDefault();
  return true;
}

type VolumeSliderProps = {
  /** 当前音量，0–1。 */
  value: number;
  /**
   * 拖动、滚轮或键盘调节时调用，已节流。`fade`：点在轨道上跳过去的（按下后还没拖动），
   * 开着“音量渐变”时渐变；拖动、滚轮、键盘不渐变。
   */
  onChange: (value: number, fade: boolean) => void;
  /** 一次调节结束时调用，参数为最终音量：松开拖动、滚轮停止、键盘松开。数值没有变化时不调用。 */
  onCommit?: (value: number) => void;
  muted?: boolean;
  label: string;
  /** 响应滚轮的区域，默认为滑块本身。传入整行可让鼠标在行内任意位置滚动调节。 */
  wheelAreaRef?: RefObject<HTMLElement | null>;
  /** 所在的滚动列表。列表可以滚动时，滚轮让给列表滚动，不再调节音量。 */
  scrollAreaRef?: RefObject<HTMLElement | null>;
  className?: string;
  /** 拖柄上方的数字气泡内容（不显示应用名称时），见 `ValueBubble`。 */
  bubble?: ReactNode;
};

/**
 * 音量滑块。拖动或滚轮调节期间以本地值为准，忽略外部传入的 `value`，
 * 避免后端推送的旧值让滑块回跳；调节结束后再与外部值同步。
 */
export function VolumeSlider({
  value,
  onChange,
  onCommit,
  muted,
  label,
  wheelAreaRef,
  scrollAreaRef,
  className,
  bubble,
}: VolumeSliderProps) {
  const [local, setLocal] = useState(value);
  const localRef = useRef(value);
  const adjusting = useRef(false);
  /** 本次调节改变过数值，结束时需要提交。 */
  const dirty = useRef(false);
  const lastSent = useRef(0);
  const trailing = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 节流中尚未发送的值。 */
  const pending = useRef<{ value: number; fade: boolean } | null>(null);
  /** 调节结束时递增，让下面的同步重新执行：调节期间被忽略的外部值此时补上。 */
  const [sync, setSync] = useState(0);
  /** 正在拖动：拖柄变宽，见下方拖柄样式。 */
  const [dragging, setDragging] = useState(false);
  const wheelEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  /** 设置“滑块样式”为胶囊：画法和设置页滑块一样，见下方。 */
  const capsule = useSettingsStore((s) => s.settings?.sliderStyle === "capsule");
  /** 设置“按住变形”：拖动时拖柄变形，见下方 group-data-drag。 */
  const morph = useSettingsStore((s) => s.settings?.sliderPressMorph ?? true);
  /** 设置“跟随圆角”：胶囊的圆角随“圆角”设置（--radius-pill），关闭时始终为圆形。 */
  const round = useSettingsStore((s) => s.settings?.sliderFollowCorners ?? true) ? "rounded-pill" : "rounded-full";
  const downX = useRef(0);
  const anchors = useBubbleAnchors();
  /** 有气泡时把根元素、看得见的拖柄设为它的锚点。 */
  const anchor = (name: string, style?: CSSProperties) =>
    bubble === undefined ? style : anchorStyle(name, style);

  /** 到头后还往外调时轨道往外带一下，见 src/lib/elastic.ts。 */
  const edge = useElasticEdge(rootRef);
  /** 看得见的拖柄位置：点击轨道、滚轮调节时带回弹，见 src/lib/slider-spring.ts。 */
  const spring = useSliderSpring(rootRef, "--vol-p", value, edge);
  /** 本次按下后还没拖动：值变化时回弹。 */
  const pressBounce = useRef(false);
  /** 这次值变化来自滚轮。 */
  const wheelBounce = useRef(false);
  /** 正在拖动（按下后移动超过 DRAG_SLOP）：拖柄跟着指针走，见 `spring.track`。 */
  const following = useRef(false);
  /** 按下时滑块的位置，与 Radix 把指针换算成数值时用的相同。 */
  const downRect = useRef<DOMRect | null>(null);

  // 在绘制前更新，第一次显示时拖柄就在正确位置。
  useLayoutEffect(() => {
    const wheel = wheelBounce.current;
    wheelBounce.current = false;
    if (following.current) return;
    spring.to(local, pressBounce.current ? "bounce" : wheel ? "wheel" : null);
    // spring 只读 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  // 回调放进 ref，滚轮监听只注册一次也能拿到最新的回调。
  const onChangeRef = useRef(onChange);
  const onCommitRef = useRef(onCommit);
  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;

  /** 外部值跳变（如切换输出设备）时的过渡动画，见下方；不为 0 时动画还在进行。 */
  const glide = useRef(0);
  const stopGlide = () => {
    cancelAnimationFrame(glide.current);
    glide.current = 0;
  };

  // 依赖 sync：调节结束后即使外部值没再变化，也重新同步一次。
  useEffect(() => {
    if (adjusting.current) return;
    const from = localRef.current;
    const gliding = glide.current !== 0;
    stopGlide();
    const reduced = reducedMotion();
    // 外部值一次变化较大时（切换输出设备，新设备音量不同）滑过去，不直接跳到新位置。
    // 小的变化（外部逐格调节、同步）直接设置，免得滑块总是落后；但正在滑动时（拖动组音量、应用场景时
    // 成员接连收到大小不一的变化）从当前位置接着滑向新值，直接设置会从半路跳到终点，看起来抽一下。
    if (reduced || (!gliding && Math.abs(value - from) < GLIDE_MIN)) {
      setLocal(value);
      localRef.current = value;
      return;
    }
    if (value === from) return;
    const start = performance.now();
    const step = (now: number) => {
      // rAF 的时间是这一帧开始的时刻，可能早于发起动画时记下的 performance.now()，第一帧差值为负：
      // 缓动曲线在负数处小于 0，拖柄会先往反方向闪一下（切换场景时实测越过约 13%）。
      const p = Math.max(0, Math.min(1, (now - start) / GLIDE_MS));
      // 先快后慢（ease-out cubic），与窗口和列表动画的曲线接近。
      const next = from + (value - from) * (1 - (1 - p) ** 3);
      setLocal(next);
      localRef.current = next;
      glide.current = p < 1 ? requestAnimationFrame(step) : 0;
    };
    glide.current = requestAnimationFrame(step);
    // 不清零：值又变化时下一次据此知道动画还没走完。
    return () => cancelAnimationFrame(glide.current);
  }, [value, sync]);

  useEffect(
    () => () => {
      if (trailing.current) clearTimeout(trailing.current);
      if (wheelEnd.current) clearTimeout(wheelEnd.current);
      stopGlide();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const emit = (next: number, fade: boolean) => {
    pending.current = null;
    lastSent.current = Date.now();
    onChangeRef.current(next, fade);
  };

  const send = (next: number, fade: boolean) => {
    if (trailing.current) clearTimeout(trailing.current);
    trailing.current = null;
    const wait = SEND_INTERVAL_MS - (Date.now() - lastSent.current);
    if (wait <= 0) {
      emit(next, fade);
    } else {
      // 节流窗口内的最后一个值延后发送，保证最终值一定送达。
      pending.current = { value: next, fade };
      trailing.current = setTimeout(() => {
        trailing.current = null;
        emit(next, fade);
      }, wait);
    }
  };

  const update = (next: number) => {
    const clamped = Math.min(1, Math.max(0, Math.round(next * 100) / 100));
    if (clamped === localRef.current) return;
    localRef.current = clamped;
    dirty.current = true;
    setLocal(clamped);
    send(clamped, pressBounce.current);
  };

  /**
   * 一次调节结束：先立即发出节流中待发的值，再提交最终值（否则提交时最终值可能还没发出），
   * 然后恢复与外部值同步。可以重复调用：数值没变过时不提交。只读 ref，滚轮监听中也可调用。
   */
  const finish = () => {
    if (trailing.current) {
      clearTimeout(trailing.current);
      trailing.current = null;
    }
    if (pending.current !== null) emit(pending.current.value, pending.current.fade);
    adjusting.current = false;
    pressBounce.current = false;
    if (following.current) {
      following.current = false;
      // 拖柄停在指针处，与取整后的数值最多差半格，收拢过去。
      spring.track(localRef.current, true);
    }
    edge.release();
    setDragging(false);
    setSync((n) => n + 1);
    if (dirty.current) {
      dirty.current = false;
      onCommitRef.current?.(localRef.current);
    }
  };

  // 滚轮：向上增大、向下减小。须用非被动监听才能阻止外层列表同时滚动。
  useEffect(() => {
    const root = wheelAreaRef?.current ?? rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      // 每次都重新判断，应用增减后立即生效。
      const scroll = scrollAreaRef?.current;
      if (scroll && scroll.scrollHeight > scroll.clientHeight) return;
      e.preventDefault();
      stopGlide();
      adjusting.current = true;
      wheelBounce.current = true;
      const up = e.deltaY < 0;
      if (localRef.current === (up ? 1 : 0)) edge.kick(up ? 1 : -1);
      update(localRef.current + (up ? WHEEL_STEP : -WHEEL_STEP));
      if (wheelEnd.current) clearTimeout(wheelEnd.current);
      wheelEnd.current = setTimeout(finish, WHEEL_END_MS);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
    // update、finish、edge 只读 ref，无需作为依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wheelAreaRef, scrollAreaRef]);

  return (
    <SliderPrimitive.Root
      ref={rootRef}
      data-drag={(dragging && morph) || undefined}
      // 按着时显示音量气泡（拖出这一行也显示），见 src/index.css 的 [data-value-bubble]。
      data-volume-slider
      data-pressed={dragging || undefined}
      style={anchor(anchors.range)}
      className={cn(
        // 高度即可点击范围：比轨道高得多，便于点中；与旁边的静音按钮等高。
        "group relative flex h-7 w-full cursor-pointer touch-none items-center select-none",
        muted && "opacity-50",
        className,
      )}
      min={0}
      max={100}
      step={1}
      value={[Math.round(local * 100)]}
      aria-label={label}
      // 只有拖柄带 role="slider"，点在轨道上时也不应切换应用详情（见 src/lib/app-details.ts）。
      data-no-details
      onPointerDown={(e) => {
        if (ignoreNonPrimary(e)) return;
        // 正在滑向新值时开始拖动：停在当前位置，由拖动接管。
        stopGlide();
        adjusting.current = true;
        setDragging(true);
        pressBounce.current = true;
        edge.press(e);
        downX.current = e.clientX;
        downRect.current = e.currentTarget.getBoundingClientRect();
      }}
      onPointerMove={(e) => {
        const r = downRect.current;
        if (adjusting.current && e.buttons && r) {
          const join = pressBounce.current && Math.abs(e.clientX - downX.current) > DRAG_SLOP;
          if (join) {
            pressBounce.current = false;
            following.current = true;
          }
          if (following.current) {
            spring.track(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), join);
          }
        }
        // Radix 拖动时捕获了指针，拖到滑块外面也会收到。
        edge.move(e);
      }}
      onKeyDown={(e) => edge.keyDown(e, localRef.current === 0, localRef.current === 1)}
      // Radix 只在数值变化时调用 onValueCommit：按下后没拖动、拖回原值，或拖动中窗口失焦
      // 丢失指针捕获时都不会调用，因此松开和丢失捕获时也要结束调节，否则之后一直忽略外部音量。
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onValueChange={([v]) => update(v / 100)}
      onValueCommit={finish}
    >
      {/*
        看得见的轨道填充和拖柄都按 --vol-p 自己画（见上方弹簧），不用 Radix 的 Range 和拖柄位置，
        点击时才能回弹；Radix 的拖柄不可见，只负责焦点、键盘和读屏。
        弹性边界只平移看得见的部分（STRETCH_CLASS），根元素是点击区域，不动。
      */}
      {capsule ? (
        // 胶囊：白色拖柄嵌在粗轨道里，填充包住拖柄，颜色和设置页滑块共用，见 src/index.css 的 --slider-rail、--slider-fill，四周缩进相同，见 src/index.css 的 --capsule-inset。按住时见 PRESS_LOOK。
        // 圆角见上方 `round`：拖柄与轨道同一个值，
        // 直角、轻度时差别看不出来，标准、圆润时都是全圆。
        <SliderPrimitive.Track
          className={cn(
            "relative h-(--volume-track) grow overflow-hidden bg-(--slider-rail)",
            round,
            STRETCH_CLASS,
          )}
        >
          <span
            style={{ width: `calc(${thumbX(CAPSULE_THUMB)} + ${CAPSULE_THUMB} / 2)` }}
            className={cn("absolute inset-y-0 left-0 bg-(--slider-fill)", round)}
          />
          <span
            style={anchor(anchors.thumb, { left: `calc(${thumbX(CAPSULE_THUMB)} - ${CAPSULE_THUMB} / 2)` })}
            className="absolute inset-y-0 w-(--capsule-thumb)"
          >
            <span
              className={cn(
                "absolute inset-(--capsule-inset)",
                round,
                PILL_THUMB_LOOK,
                PRESS_LOOK,
              )}
            />
          </span>
        </SliderPrimitive.Track>
      ) : (
        // 粗细随设置“轨道粗细”变化，见 src/index.css 的 --volume-track。填充只画到拖柄中心，
        // 在最左边时被拖柄盖住，不会在拖柄左边露出一截。
        // 两端各缩进 3px：拖柄是圆的，按住时还会缩小（scale-80），到头时轨道的圆头会从拖柄外露出一截。
        // 填充仍按轨道宽度画到拖柄附近，偏差不到 3px，被拖柄盖住。
        <SliderPrimitive.Track
          className={cn(
            "relative mx-[3px] h-(--volume-track) grow overflow-hidden rounded-full bg-muted-foreground/25",
            STRETCH_CLASS,
          )}
        >
          <span
            style={{ width: thumbX(CLASSIC_THUMB) }}
            className="absolute inset-y-0 left-0 rounded-full bg-primary"
          />
        </SliderPrimitive.Track>
      )}
      {!capsule && (
        <span
          aria-hidden
          style={anchor(anchors.thumb, { left: `calc(${thumbX(CLASSIC_THUMB)} - ${CLASSIC_THUMB} / 2)` })}
          className={cn(
            "pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 rounded-full",
            STRETCH_CLASS,
            "before:absolute before:inset-0 before:rounded-full before:border-4 before:border-primary before:bg-background before:shadow-sm before:content-['']",
            "group-hover:before:border-[3px]",
            // 按住时的手感同 PRESS_LOOK（作用在伪元素上，所以单独写）；经典拖柄小，缩得多一点。
            "motion-safe:before:transition-[border-width,scale] motion-safe:before:duration-[400ms] before:ease-[cubic-bezier(0.3,1.6,0.5,1)]",
            "group-data-drag:before:scale-80 group-data-drag:before:duration-100 group-data-drag:before:ease-out",
          )}
        />
      )}
      <SliderPrimitive.Thumb
        className={cn(
          "block focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          STRETCH_CLASS,
          // 与看得见的拖柄同宽，Radix 把它限制在轨道内的方式才和 thumbX 一致。
          capsule ? cn("h-(--volume-track) w-(--capsule-thumb)", round) : "size-4 rounded-full",
        )}
      />
      {bubble !== undefined && (
        <ValueBubble kind="volume" anchors={anchors}>
          {bubble}
        </ValueBubble>
      )}
    </SliderPrimitive.Root>
  );
}
