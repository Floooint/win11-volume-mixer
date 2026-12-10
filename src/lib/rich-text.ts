/**
 * 文案中的样式标记：`[warn]文字[/]`，可以嵌套，`[/]` 结束最近一个标记。
 * 不认识的标记和多余的 `[/]` 按原样显示；没有结束的标记到文案末尾为止。
 */
export const RICH_TAGS = ["b", "i", "accent", "warn", "danger", "muted", "badge", "rainbow", "wave"] as const;

export type RichTag = (typeof RICH_TAGS)[number];
export type RichNode = string | { tag: RichTag; children: RichNode[] };

export function parseRich(text: string): RichNode[] {
  const root: RichNode[] = [];
  const stack: RichNode[][] = [root];
  let last = 0;
  for (const match of text.matchAll(/\[(\/|[a-z]+)\]/g)) {
    const name = match[1];
    const close = name === "/";
    if (close ? stack.length === 1 : !(RICH_TAGS as readonly string[]).includes(name)) continue;
    const top = stack[stack.length - 1];
    if (match.index > last) top.push(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (close) {
      stack.pop();
    } else {
      const node = { tag: name as RichTag, children: [] };
      top.push(node);
      stack.push(node.children);
    }
  }
  if (last < text.length) stack[stack.length - 1].push(text.slice(last));
  return root;
}

/** 去掉标记后的纯文字。 */
export function plainText(nodes: RichNode[]): string {
  return nodes.map((n) => (typeof n === "string" ? n : plainText(n.children))).join("");
}

/** 去掉文案中的标记，用于无障碍标签、提示等只能显示纯文字的地方。 */
export function plain(text: string): string {
  return plainText(parseRich(text));
}
