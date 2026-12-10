import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { getCurrentWindow } from "@tauri-apps/api/window";
import React from "react";
import ReactDOM from "react-dom/client";
import { commands, events } from "./bindings";
import App, { SettingsWindow } from "./App";
import { DetailsView } from "./components/DetailsView";
import { installContextMenu } from "./lib/context-menu";
import { installArrowNav, isTextInput } from "./lib/keyboard-nav";
import { markOpen, readyAndReportOpenTiming } from "./lib/open-timing";
import { installScrollbarHover } from "./lib/scrollbar";
import "./index.css";

// 打包后所有模块在同一个脚本中，执行到这里说明脚本已解析、各模块已初始化。
markOpen("脚本执行到入口");

// 同一份页面同时用于主窗口、应用详情浮窗（见 src-tauri/src/details.rs）和设置窗口（settings_window.rs）。
const label = getCurrentWindow().label;
const isDetails = label === "details";
const isMain = label === "main";
let listening: Promise<unknown> = Promise.resolve();

installContextMenu();
installScrollbarHover();
if (!isDetails) installArrowNav();
// 主窗口的页面背景透明，底色画在面板上（见 index.css）。
if (isMain) {
  document.documentElement.dataset.window = "main";
  // 面板滑入期间屏蔽鼠标交互（见 index.css 与 window.rs 的 `PanelEnteringEvent`）。
  // 新建的窗口第一次显示也要滑入，默认先屏蔽。
  document.documentElement.dataset.entering = "";
  listening = events.windowEntering.listen(({ payload }) => {
    if (payload.entering) document.documentElement.dataset.entering = "";
    else {
      delete document.documentElement.dataset.entering;
      // 打开（滑入结束）时焦点放到总音量滑块上，可以直接用方向键调；先不显示焦点框，按键后再显示。
      const master = document.querySelector<HTMLElement>("[data-master-volume] [role=slider]");
      if (master) {
        document.documentElement.dataset.quietFocus = "";
        master.focus();
      }
    }
  });
  // 单按 Alt / Ctrl / Shift / Win 不算：按住 Alt 等不该冒出焦点框，和修饰键一起按的键才算。
  const MODIFIERS = new Set(["Alt", "Control", "Shift", "Meta", "AltGraph"]);
  window.addEventListener(
    "keydown",
    (e) => {
      if (!MODIFIERS.has(e.key)) delete document.documentElement.dataset.quietFocus;
    },
    true,
  );
  // Esc 收起主窗口。设备列表、对话框、下拉框、拖动中由它们先处理（阻止冒泡或标记已处理），输入框里只取消输入。
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !isTextInput(e.target)) {
      void commands.hideMainWindow();
    }
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isDetails ? (
      // 浮窗不经过 App，单独提供 Tooltip 的 Provider（路径链接的提示）。
      <TooltipPrimitive.Provider delayDuration={300}>
        <DetailsView />
      </TooltipPrimitive.Provider>
    ) : isMain ? (
      <App />
    ) : (
      <SettingsWindow />
    )}
  </React.StrictMode>,
);

// 等浏览器完成首帧绘制后再通知后端显示窗口，避免出现空白窗口。浮窗和设置窗口各自报告就绪。
if (isMain) {
  requestAnimationFrame(() => {
    markOpen("首帧开始");
    // 监听注册完成后再显示，不会漏掉滑入结束的事件而一直屏蔽交互。
    requestAnimationFrame(() => void listening.then(readyAndReportOpenTiming));
  });
}
