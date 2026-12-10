import { type CSSProperties, Fragment, type ReactNode } from "react";
import { parseRich, plainText, type RichNode, type RichTag } from "@/lib/rich-text";

/**
 * 显示带样式标记的文案（语法见 src/lib/rich-text.ts）：
 * - `[b]` 加粗、`[i]` 斜体
 * - `[accent]` 强调色、`[warn]` 橙色、`[danger]` 红色、`[muted]` 浅灰，深浅色主题下各有对应颜色
 * - `[badge]` 强调色底的小标签（如“Beta”），样子同设置目录里的“新版本”
 * - `[rainbow]` 彩虹色，颜色一直流动
 * - `[wave]` 文字像波浪一样一直浮动
 * 系统开启“减少动画”时不播放动画（见 index.css）。设置窗口关闭即销毁，动画不会在后台一直运行。
 */
export function RichText({ text }: { text: string }) {
  return <>{renderNodes(parseRich(text), {})}</>;
}

/** 文案是字符串时按样式标记显示，其他内容原样返回。 */
export function rich(content: ReactNode): ReactNode {
  return typeof content === "string" ? <RichText text={content} /> : content;
}

const CLASSES: Partial<Record<RichTag, string>> = {
  accent: "text-primary",
  warn: "text-warning",
  danger: "text-destructive",
  muted: "text-muted-foreground",
  badge:
    "inline-block rounded-full bg-primary px-1.5 align-middle text-2xs leading-4 font-normal text-primary-foreground",
};

/** 彩虹从红色开始，到紫色结束。 */
const RAINBOW_START = 25;
const RAINBOW_SPAN = 300;
/** 波浪中相邻两个字开始浮动的间隔。 */
const WAVE_STAGGER_MS = 70;

const segmenter = new Intl.Segmenter();

/**
 * 彩虹和波浪按字计算颜色和延迟，序号在渲染时依次递增。
 * 所以这里都是直接调用的函数，不拆成组件：组件会推迟渲染，序号就不再按文字顺序。
 */
type Context = {
  rainbow?: { index: number; count: number };
  wave?: { index: number };
};

function renderNodes(nodes: RichNode[], ctx: Context): ReactNode[] {
  return nodes.map((node, i) => (
    <Fragment key={i}>
      {typeof node === "string" ? renderChars(node, ctx) : renderElement(node, ctx)}
    </Fragment>
  ));
}

function renderElement(node: Exclude<RichNode, string>, ctx: Context): ReactNode {
  switch (node.tag) {
    case "b":
      return <strong className="font-semibold">{renderNodes(node.children, ctx)}</strong>;
    case "i":
      return <em className="italic">{renderNodes(node.children, ctx)}</em>;
    case "rainbow": {
      const count = countChars(node.children);
      return (
        <span className="rich-rainbow">
          {renderNodes(node.children, { ...ctx, rainbow: { index: 0, count } })}
        </span>
      );
    }
    case "wave":
      return (
        <Wave label={plainText(node.children)}>
          {renderNodes(node.children, { ...ctx, wave: { index: 0 } })}
        </Wave>
      );
    default:
      return <span className={CLASSES[node.tag]}>{renderNodes(node.children, ctx)}</span>;
  }
}

/**
 * 波浪：每个字单独浮动，读屏软件读取完整的一句。
 * 外层必须是 `relative`：`sr-only` 是绝对定位，没有定位的祖先时会以整个页面为参照，
 * 它在长页面底部时把页面撑出滚动条（设置窗口外层多出一条滚动条）。
 */
function Wave({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="relative">
      <span className="sr-only">{label}</span>
      <span aria-hidden>{children}</span>
    </span>
  );
}

function renderChars(text: string, ctx: Context): ReactNode {
  if (!ctx.rainbow && !ctx.wave) return text;
  return Array.from(segmenter.segment(text), ({ segment }, i) => {
    // 空白不单独浮动或着色（inline-block 中的空格会被折叠）。
    if (/^\s+$/.test(segment)) return segment;
    const style: CSSProperties = {};
    if (ctx.rainbow) {
      const { index, count } = ctx.rainbow;
      const hue = RAINBOW_START + (RAINBOW_SPAN * index) / Math.max(count - 1, 1);
      style.color = `oklch(var(--rainbow-lightness) 0.16 calc(${hue}deg + var(--rainbow-shift)))`;
      ctx.rainbow.index++;
    }
    if (ctx.wave) {
      style.animationDelay = `${ctx.wave.index * WAVE_STAGGER_MS}ms`;
      ctx.wave.index++;
    }
    return (
      <span key={i} className={ctx.wave ? "rich-wave-char" : undefined} style={style}>
        {segment}
      </span>
    );
  });
}

/** 不含空白的字数，用于把彩虹的颜色均匀分配到每个字。 */
function countChars(nodes: RichNode[]): number {
  return Array.from(segmenter.segment(plainText(nodes))).filter(
    ({ segment }) => !/^\s+$/.test(segment),
  ).length;
}
