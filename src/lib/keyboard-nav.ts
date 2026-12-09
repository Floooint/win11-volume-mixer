/**
 * 键盘规则（2026-12-09 与用户确认，代替 12-04 的“Tab 顺序不变，每个控件都能 Tab 到”）。焦点分两层：
 *
 * 卡片层：带 `data-nav="类别"` 的元素是一张卡片（设置项 `setting`、主面板音量行 `volume`、设备列表 `device`、
 * 设置导航 `page`）。↑ / ↓ 在同类卡片之间移动（按屏幕上的上下位置），Tab / Shift+Tab 按页面顺序在卡片和卡片外的控件之间
 * 移动，不经过卡片里的其他控件。焦点落在卡片的主控件上（见 `focusTarget`），直接操作：滑块 ← / → 调值，开关空格切换，
 * 下拉框 Enter 展开。有多个控件（色环、设备卡片）或只有输入框的卡片，焦点落在卡片本身。
 *
 * 控件层：在卡片本身上按 Enter / 空格，或在滑块上按 Enter（行内还有别的控件时），进入卡片；主控件是按钮
 * （`data-nav-main`，Enter 用来点它）时按 →。进入后 ↑ / ↓ / Tab 只在卡片里的控件之间循环（不经过问号和恢复默认），
 * 非滑块上的 ← / → 也是移动。Esc 回到卡片层。
 *
 * Esc 逐级往外：控件层 → 卡片层（焦点在卡片里的其他控件上时也回到主控件）→ 窗口自己处理（设置窗口先回到左侧导航再关闭，
 * 主窗口收起）。F1 聚焦卡片的问号显示说明，Delete 恢复默认（见 `SettingRow`）。对话框（`aria-modal`）打开时都不处理。
 */

const TEXT_INPUT =
  "input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable='true']";
const FOCUSABLE =
  "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]";
const SLIDER = "[role=slider], input[type=range]";
const CARD = "[data-nav]";

/** 焦点在文字输入框里：方向键、Esc 由输入框自己处理。 */
export function isTextInput(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(TEXT_INPUT);
}

const shown = (el: Element) =>
  el.getClientRects().length > 0 && !el.closest("[inert], [aria-hidden='true']");

/** 能用 Tab 到达（不含 `tabindex="-1"`）。 */
const tabbable = (el: HTMLElement) => el.tabIndex >= 0 && el.matches(FOCUSABLE) && shown(el);

const cardOf = (el: Element) => el.closest<HTMLElement>(CARD);

/** 卡片自己的控件（不含嵌套在里面的另一张卡片的），按页面顺序。 */
function controls(card: HTMLElement): HTMLElement[] {
  return [...card.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => cardOf(el) === card && tabbable(el),
  );
}

/** 进入卡片后用方向键、Tab 循环经过的控件：问号、恢复默认用 F1、Delete。 */
const innerControls = (card: HTMLElement) => controls(card).filter((el) => !el.closest("[data-nav-skip]"));

/**
 * 卡片层的焦点位置：项本身带 `data-nav-focus` 时就是它；否则优先滑块，其次标了 `data-nav-main` 的控件，
 * 只有一个控件时是它；有多个控件或只有输入框时是卡片本身（Enter 进入）。没有控件时为 `null`（如置灰的子设置），跳过。
 */
function focusTarget(card: HTMLElement): HTMLElement | null {
  if (card.hasAttribute("data-nav-focus")) return card;
  const all = controls(card);
  if (all.length === 0) return null;
  const main = all.filter((el) => !el.closest("[data-nav-skip]") && !isTextInput(el));
  const target =
    main.find((el) => el.matches(SLIDER)) ??
    main.find((el) => el.hasAttribute("data-nav-main")) ??
    (main.length === 1 ? main[0] : null);
  if (target) return target;
  if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
  return card;
}

function focus(el: HTMLElement) {
  el.focus();
  el.scrollIntoView({ block: "nearest" });
}

// ---- 卡片标记：卡片层 `data-nav-current`、控件层 `data-nav-entered`，供样式使用（见 index.css 的 .nav-card） ----

let entered: HTMLElement | null = null;
let current: HTMLElement | null = null;

function updateMarks() {
  const active = document.activeElement;
  if (entered && !(active instanceof Node && entered.contains(active))) {
    entered.removeAttribute("data-nav-entered");
    entered = null;
  }
  const card = active instanceof HTMLElement ? cardOf(active) : null;
  // 只在键盘操作时标出卡片，鼠标点击控件时不画。
  const next =
    card && !entered && active === focusTarget(card) && (active as HTMLElement).matches(":focus-visible")
      ? card
      : null;
  if (current === next) return;
  current?.removeAttribute("data-nav-current");
  next?.setAttribute("data-nav-current", "");
  current = next;
}

function setEntered(card: HTMLElement | null) {
  entered?.removeAttribute("data-nav-entered");
  entered = card;
  card?.setAttribute("data-nav-entered", "");
}

/** 卡片是否处于控件层（已按 Enter 进入）。 */
export const isEntered = (el: Element | null) => !!el && !!entered && cardOf(el) === entered;

/** 进入卡片：焦点已在卡片里的控件上时不动，否则移到选中项（如色环当前的颜色）或第一个控件。 */
export function enterCard(card: HTMLElement) {
  const inner = innerControls(card);
  if (inner.length === 0) return;
  setEntered(card);
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== card && card.contains(active)) return updateMarks();
  focus(inner.find((el) => el.matches("[aria-checked='true'], [aria-selected='true']")) ?? inner[0]);
}

/** 退回卡片层，焦点回到卡片的主控件。 */
export function leaveCard() {
  const card = entered;
  if (!card) return;
  setEntered(null);
  const main = focusTarget(card);
  if (main) focus(main);
  updateMarks();
}

/** 退回卡片层：焦点回到 `el` 所在卡片的主控件；不在卡片里时只让它失焦。用于输入框按 Enter / Esc 结束输入。 */
export function returnToCard(el: HTMLElement) {
  const card = cardOf(el);
  const target = card && focusTarget(card);
  if (card === entered) setEntered(null);
  if (target && target !== el) focus(target);
  else el.blur();
  updateMarks();
}

/** 进入卡片前、页面打开时：焦点放到 `container` 里的第一张卡片。 */
export function focusFirstCard(container: Element) {
  const list = stops().filter((el) => container.contains(el));
  const first = list.find((el) => cardOf(el)) ?? list[0];
  if (first) focus(first);
}

// ---- Tab：在“站”之间移动，卡片只算一站（它的主控件） ----

function stops(): HTMLElement[] {
  const result: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  // 同一张卡片里的控件只算一次主控件。
  const targets = new Map<HTMLElement, HTMLElement | null>();
  for (const el of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (!tabbable(el)) continue;
    const card = cardOf(el);
    if (card && !targets.has(card)) targets.set(card, focusTarget(card));
    const stop = card ? targets.get(card) : el;
    if (stop && !seen.has(stop)) {
      seen.add(stop);
      result.push(stop);
    }
  }
  return result;
}

function tabToStop(e: KeyboardEvent, target: HTMLElement) {
  const list = stops();
  if (list.length === 0) return;
  e.preventDefault();
  e.stopPropagation();
  const step = e.shiftKey ? -1 : 1;
  const card = cardOf(target);
  const here = (card && focusTarget(card)) ?? target;
  const i = list.indexOf(here);
  if (i >= 0) return focus(list[(i + step + list.length) % list.length]);
  // 焦点不在任何一站上（如未选中的导航项、页面空白处）：按页面顺序找前后最近的一站。
  const after = list.findIndex(
    (el) => !!(target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
  const a = after < 0 ? list.length : after;
  focus(step > 0 ? list[a % list.length] : list[(a - 1 + list.length) % list.length]);
}

// ---- ↑ / ↓：卡片层在同类卡片之间移动 ----

function moveToCard(e: KeyboardEvent, target: HTMLElement) {
  const item = cardOf(target);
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
    if (next) return focus(next);
  }
}

// ---- 控件层：只在卡片里移动 ----

function moveWithin(e: KeyboardEvent, card: HTMLElement, target: HTMLElement, step: number) {
  const items = innerControls(card);
  if (items.length === 0) return;
  e.preventDefault();
  e.stopPropagation();
  const i = items.indexOf(target);
  const next = i < 0 ? (step > 0 ? 0 : items.length - 1) : (i + step + items.length) % items.length;
  focus(items[next]);
}

function onEnteredKey(e: KeyboardEvent, card: HTMLElement, target: HTMLElement) {
  const text = isTextInput(target);
  if (e.key === "Tab") return moveWithin(e, card, target, e.shiftKey ? -1 : 1);
  if (e.shiftKey || text) return;
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    return moveWithin(e, card, target, e.key === "ArrowDown" ? 1 : -1);
  }
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !target.matches(SLIDER)) {
    moveWithin(e, card, target, e.key === "ArrowRight" ? 1 : -1);
  }
}

const dialogOpen = () => !!document.querySelector("[aria-modal='true']");

/** 捕获阶段：先于控件处理移动焦点的按键。 */
function onKeyDown(e: KeyboardEvent) {
  if (e.altKey || e.ctrlKey || e.metaKey || dialogOpen()) return;
  const target = e.target;
  // 录入快捷键时方向键、Tab 是要录的键；下拉框展开时由它自己处理。
  if (!(target instanceof HTMLElement) || target.closest("[data-recording], [role=listbox]")) return;
  if (entered && !entered.contains(target)) setEntered(null);
  if (e.key === "F1") {
    const card = cardOf(target);
    const help = card && controls(card).find((el) => el.hasAttribute("data-nav-help"));
    if (!help) return;
    e.preventDefault();
    setEntered(card);
    return focus(help);
  }
  if (entered) return onEnteredKey(e, entered, target);
  if (e.key === "Tab") return tabToStop(e, target);
  // 主控件是按钮（如设备列表的设备名，Enter 用来选中）时，→ 进入这一行，移到它后面的控件（如“⋯”）。
  if (e.key === "ArrowRight" && !e.shiftKey && target.hasAttribute("data-nav-main")) {
    const card = cardOf(target);
    if (card && innerControls(card).length > 1) {
      setEntered(card);
      return moveWithin(e, card, target, 1);
    }
  }
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !isTextInput(target)) {
    moveToCard(e, target);
  }
}

/** 冒泡阶段：控件自己处理过（`preventDefault`）的 Enter / 空格 / Esc 不再处理。 */
function onKeyDownLate(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
  const target = e.target;
  if (!(target instanceof HTMLElement) || dialogOpen()) return;
  const card = cardOf(target);
  if (e.key === "Escape") {
    if (isTextInput(target)) return;
    if (entered) {
      e.preventDefault();
      return leaveCard();
    }
    const main = card && focusTarget(card);
    if (main && main !== target) {
      e.preventDefault();
      focus(main);
    }
    return;
  }
  if ((e.key !== "Enter" && e.key !== " ") || !card || entered) return;
  const onCard = target === card && !card.hasAttribute("data-nav-focus");
  const onSlider = e.key === "Enter" && target.matches(SLIDER) && target === focusTarget(card);
  if (!onCard && !onSlider) return;
  // 滑块所在的卡片里没有别的控件时，没有可进入的。
  if (innerControls(card).length < (onCard ? 1 : 2)) return;
  e.preventDefault();
  enterCard(card);
}

/**
 * WebView2 在 125% 等非整数缩放下，焦点环（`ring`，画在元素外侧的阴影）消失时少重绘最外缘的半个像素，
 * 留下一条 1px 的线。失焦时给元素和它的父元素（档位滑块等把焦点环画在外层）临时加一圈比焦点环
 * （最大 `ring-2` + `ring-offset-1`）更大的透明阴影，扩大这次重绘的范围，两帧后去掉。
 * 行内写了阴影的元素（由 React 设置）不动，以免去掉时连它一起清掉。
 */
function repaintRing(el: EventTarget | null) {
  if (!(el instanceof HTMLElement)) return;
  for (const node of [el, el.parentElement]) {
    if (!node || node.style.boxShadow) continue;
    const shadow = getComputedStyle(node).boxShadow;
    node.style.boxShadow = `${shadow === "none" ? "" : `${shadow}, `}0 0 0 4px transparent`;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => node.style.removeProperty("box-shadow")),
    );
  }
}

/** 在窗口上注册键盘规则（主窗口、设置窗口各一次）。 */
export function installArrowNav() {
  window.addEventListener("keydown", onKeyDown, true);
  // 先于各窗口自己的 Esc 处理注册（main.tsx 和 SettingsPage 都在它之后），同一阶段按注册顺序执行。
  window.addEventListener("keydown", onKeyDownLate);
  document.addEventListener("focusin", updateMarks);
  document.addEventListener("focusout", (e) => {
    repaintRing(e.target);
    if (!e.relatedTarget) requestAnimationFrame(updateMarks);
  });
}
