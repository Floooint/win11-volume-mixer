/**
 * 键盘规则（2026-12-04 与用户确认）：← / → 调值，Home / End 到两端，PageUp / PageDown 大步调（控件自带）；
 * ↑ / ↓ 不调值，在同类项之间移动焦点；Tab 顺序不变，每个控件仍都能 Tab 到。
 *
 * 同类项带 `data-nav="类别"`（主面板音量行 `volume`、设备列表 `device`、设置项 `setting`、设置导航 `page`），
 * 按屏幕上的上下位置排列。焦点移到相邻项里：项本身带 `data-nav-focus` 时就是它，否则优先滑块，
 * 其次第一个可聚焦的控件（跳过 `data-nav-skip` 的问号、恢复默认按钮和文字输入框）。
 */

const TEXT_INPUT =
  "input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable='true']";
const FOCUSABLE = "button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])";
const SLIDER = "[role=slider], input[type=range]";

/** 焦点在文字输入框里：方向键、Esc 由输入框自己处理。 */
export function isTextInput(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(TEXT_INPUT);
}

const shown = (el: Element) =>
  el.getClientRects().length > 0 && !el.closest("[inert], [aria-hidden='true']");

/** 属于 `item` 本身（不在里面嵌套的另一项中）的元素。 */
const ownedBy = (el: Element, item: Element) => el.closest("[data-nav]") === item;

function focusTarget(item: HTMLElement): HTMLElement | null {
  if (item.hasAttribute("data-nav-focus")) return item;
  const candidates = [...item.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => ownedBy(el, item) && shown(el) && !el.closest("[data-nav-skip]") && !isTextInput(el),
  );
  return candidates.find((el) => el.matches(SLIDER)) ?? candidates[0] ?? null;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const target = e.target;
  // 录入快捷键时方向键是要录的键。
  if (!(target instanceof Element) || isTextInput(target) || target.closest("[data-recording]")) return;
  const item = target.closest<HTMLElement>("[data-nav]");
  // 不在任何一项里的滑块（如快速入门）也不再用 ↑ / ↓ 调值。
  if (!item && !target.matches(SLIDER)) return;
  // 捕获阶段拦下，滑块、下拉框不再把 ↑ / ↓ 当成调值、展开。
  e.preventDefault();
  e.stopPropagation();
  if (!item) return;
  const items = [...document.querySelectorAll<HTMLElement>(`[data-nav="${item.dataset.nav}"]`)]
    .filter(shown)
    .map((el) => ({ el, top: el.getBoundingClientRect().top }))
    .sort((a, b) => a.top - b.top)
    .map((x) => x.el);
  const step = e.key === "ArrowDown" ? 1 : -1;
  // 相邻项没有可聚焦的控件（如置灰的设置项）时跳过它。
  for (let i = items.indexOf(item) + step; i >= 0 && i < items.length; i += step) {
    const next = focusTarget(items[i]);
    if (next) {
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      return;
    }
  }
}

/** 在窗口上注册 ↑ / ↓ 的处理（主窗口、设置窗口各一次）。 */
export function installArrowNav() {
  window.addEventListener("keydown", onKeyDown, true);
}
