import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { MotionConfig } from "motion/react";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { commands } from "@/bindings";
import { MainPage } from "@/components/MainPage";
import { QuickStart } from "@/components/QuickStart";
import { SettingsPage } from "@/components/SettingsPage";
import { useApplyAccent, useSystemAccent } from "@/lib/accent";
import { markOpen } from "@/lib/open-timing";
import { useAudioStore } from "@/stores/audio";
import { useSettingsStore, useSettingsSync } from "@/stores/settings";

/** 主窗口和设置窗口共用：订阅音频状态、读取并同步设置、应用强调色、字体和外观设置。 */
function WindowShell({ children }: { children: ReactNode }) {
  const connect = useAudioStore((s) => s.connect);
  const loadSettings = useSettingsStore((s) => s.load);
  const accent = useSettingsStore((s) => s.settings?.accent ?? null);
  const systemAccent = useSystemAccent();
  useApplyAccent(accent, systemAccent);
  // 默认是自带字体，选系统字体时才加标记（见 src/index.css）。
  const font = useSettingsStore((s) => s.settings?.font);
  useEffect(() => {
    if (font === "system") document.documentElement.dataset.font = "system";
    else delete document.documentElement.dataset.font;
  }, [font]);
  // 圆角、字号、界面密度、滑块样式、界面动效（见 src/index.css）。在绘制前应用，打开窗口时不闪默认外观。
  // 圆角、字号、密度、滑块样式只改主面板（CSS 按 data-window 区分；字号只在主窗口设置）。
  const corners = useSettingsStore((s) => s.settings?.corners ?? "standard");
  const fontScale = useSettingsStore((s) => s.settings?.fontScale ?? 100);
  const density = useSettingsStore((s) => s.settings?.density ?? "standard");
  const sliderStyle = useSettingsStore((s) => s.settings?.sliderStyle ?? "classic");
  const sliderTrack = useSettingsStore((s) => s.settings?.sliderTrack ?? "standard");
  const motion = useSettingsStore((s) => s.settings?.motion ?? "full");
  const popupGuard = useSettingsStore((s) => s.settings?.popupGuard ?? true);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (corners === "standard") delete root.dataset.corners;
    else root.dataset.corners = corners;
    if (density === "standard") delete root.dataset.density;
    else root.dataset.density = density;
    if (sliderStyle === "classic") delete root.dataset.slider;
    else root.dataset.slider = sliderStyle;
    if (sliderTrack === "standard") delete root.dataset.track;
    else root.dataset.track = sliderTrack;
    if (root.dataset.window === "main") {
      root.style.setProperty("--font-scale", String(fontScale / 100));
    }
    if (motion === "full") delete root.dataset.motion;
    else root.dataset.motion = motion;
    // 关闭动画保护时，面板滑入、滑出期间也响应鼠标（见 src/index.css）。
    if (popupGuard) delete root.dataset.unguarded;
    else root.dataset.unguarded = "";
  }, [corners, fontScale, density, sliderStyle, sliderTrack, motion, popupGuard]);
  useSettingsSync();
  useEffect(() => connect(), [connect]);
  useEffect(() => void loadSettings(), [loadSettings]);

  return (
    // 系统开启“减少动画”或界面动效设为减弱时，Motion 动画（列表等）只保留透明度变化；关闭时直接完成。
    <MotionConfig
      reducedMotion={motion === "full" ? "user" : "always"}
      skipAnimations={motion === "off"}
    >
      <TooltipPrimitive.Provider delayDuration={300}>
        <main className="h-screen overflow-hidden text-sm">{children}</main>
      </TooltipPrimitive.Provider>
    </MotionConfig>
  );
}

export default function App() {
  useLayoutEffect(() => markOpen("React 首次渲染完成"), []);
  return (
    <WindowShell>
      {/* 设置在主窗口旁边的单独窗口中打开，调设置时能同时看到主界面。 */}
      {/* 设置按钮：没打开时打开，已打开时关闭。 */}
      <MainPage onOpenSettings={() => void commands.toggleSettingsWindow()} />
    </WindowShell>
  );
}

/**
 * 设置窗口（`settings`）。没有注入初始数据，设置读取完成并渲染后才通知后端定位并显示，
 * 不会先显示空白窗口。
 */
export function SettingsWindow() {
  const loaded = useSettingsStore((s) => s.settings !== null);
  useEffect(() => {
    if (!loaded) return;
    // 等首帧绘制完成再显示。
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => void commands.settingsReady());
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded]);

  // 还没看过快速入门时后端注入 `__QUICKSTART__`，先显示快速入门，结束后直接关闭窗口；
  // 从“关于”页重新打开的，结束后回到设置。
  const [quickstart, setQuickstart] = useState<"first" | "again" | null>(
    window.__QUICKSTART__ ? "first" : null,
  );
  const close = () => void commands.closeSettingsWindow();

  return (
    <WindowShell>
      {quickstart ? (
        <QuickStart onClose={quickstart === "first" ? close : () => setQuickstart(null)} />
      ) : (
        <SettingsPage onClose={close} onQuickStart={() => setQuickstart("again")} />
      )}
    </WindowShell>
  );
}

declare global {
  interface Window {
    /** 设置窗口先显示快速入门（src-tauri/src/settings_window.rs 创建窗口时注入）。 */
    __QUICKSTART__?: boolean;
    /** 设置窗口先显示哪一页（如主界面右键“打开设备列表”时为 `outputs`），同上注入。 */
    __SETTINGS_PAGE__?: string | null;
  }
}
