import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { getCurrentWindow } from "@tauri-apps/api/window";
import React from "react";
import ReactDOM from "react-dom/client";
import App, { SettingsWindow } from "./App";
import { DetailsView } from "./components/DetailsView";
import { installContextMenu } from "./lib/context-menu";
import { markOpen, readyAndReportOpenTiming } from "./lib/open-timing";
import "./index.css";

// 打包后所有模块在同一个脚本中，执行到这里说明脚本已解析、各模块已初始化。
markOpen("脚本执行到入口");

// 同一份页面同时用于主窗口、应用详情浮窗（见 src-tauri/src/details.rs）和设置窗口（settings_window.rs）。
const label = getCurrentWindow().label;
const isDetails = label === "details";
const isMain = label === "main";

installContextMenu();
// 主窗口的页面背景透明，底色画在面板上（见 index.css）。
if (isMain) document.documentElement.dataset.window = "main";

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
    requestAnimationFrame(() => void readyAndReportOpenTiming());
  });
}
