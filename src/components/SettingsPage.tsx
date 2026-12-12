import {
  AppWindow,
  Clapperboard,
  ExternalLink,
  History,
  Info,
  Keyboard,
  LayoutGrid,
  type LucideIcon,
  PanelBottom,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Speaker,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type SavedApp,
  type Settings_Serialize as Settings,
  type SystemSettingsPage,
} from "@/bindings";
import { LinkButton } from "@/components/Button";
import { AdvancedSettings } from "@/components/AdvancedSettings";
import { AnimationSettings } from "@/components/AnimationSettings";
import { AppearanceSettings } from "@/components/AppearanceSettings";
import { TrayColorSetting } from "@/components/ColorSettings";
import { GeneralSettings } from "@/components/GeneralSettings";
import { MainWindowSettings } from "@/components/MainWindowSettings";
import { AboutPage } from "@/components/AboutPage";
import { useUpdateStatus } from "@/lib/update";
import { focusFirstCard, isTextInput } from "@/lib/keyboard-nav";
import { AmpSettings } from "@/components/AmpSettings";
import { AppsSettings } from "@/components/AppsSettings";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { OutputSettings } from "@/components/OutputSettings";
import { UndoToast } from "@/components/UndoToast";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Ripple } from "@/components/Ripple";
import { ShortcutSettings, WheelModifierSettings } from "@/components/ShortcutSettings";
import { TaskbarWheelSetting, TrayStyleSetting } from "@/components/SharedSettings";
import { Tooltip } from "@/components/Tooltip";
import { SettingRow, SettingsCard, SettingsGroup, Switch } from "@/components/SettingControls";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import { fmt, t } from "@/lib/strings";

/** 已保存的场景列表，每项右侧一个删除按钮。 */
function SavedAppList({
  apps,
  actionLabel,
  onAction,
}: {
  apps: SavedApp[];
  actionLabel: string;
  onAction: (appId: string) => void;
}) {
  return (
    <ul className="flex flex-col">
      {apps.map((app) => (
        <li key={app.appId} className="flex items-center justify-between gap-2 py-0.5">
          <OverflowText>{app.name}</OverflowText>
          <LinkButton onClick={() => onAction(app.appId)} className="shrink-0 px-2 text-xs">
            {actionLabel}
          </LinkButton>
        </li>
      ))}
    </ul>
  );
}

const SYSTEM_PAGES: { page: SystemSettingsPage; label: string }[] = [
  { page: "volumeMixer", label: t.common.volumeMixer },
  { page: "sound", label: t.common.soundSettings },
  { page: "soundControlPanel", label: t.common.moreSoundSettings },
];

/** “输出设备”页标题右侧：打开 Windows 设置中的音量合成器和声音设置（同任务栏音量图标的右键菜单）。 */
function SystemSoundLinks() {
  const [error, setError] = useState<string | null>(null);
  const open = async (page: SystemSettingsPage) => {
    const result = await commands.openSystemSettings(page);
    setError(result.status === "error" ? result.error.message : null);
  };
  return (
    <nav aria-label={t.settings.systemLinks} className="flex shrink-0 flex-col items-end">
      <span className="flex items-center gap-1">
        {SYSTEM_PAGES.map(({ page, label }) => (
          <LinkButton
            key={page}
            onClick={() => void open(page)}
            // 内边距较小：三个链接和“恢复默认”要和页面标题放在同一行。
            className="inline-flex items-center gap-1 px-1 text-xs"
          >
            {label}
            <ExternalLink size={11} aria-hidden className="shrink-0" />
          </LinkButton>
        ))}
      </span>
      {error && <span className="text-11 text-destructive">{error}</span>}
    </nav>
  );
}

/**
 * 各页“恢复默认”恢复的设置项。只含偏好，不含置顶、隐藏、分组、场景、重命名、常用设备，以及应用和
 * 设备记录这些用户数据；开机自启以系统中的注册为准，也不在其中。“关于”页没有可以恢复的设置。
 */
const PAGE_DEFAULTS: Partial<Record<PageKey, { keys: (keyof Settings)[]; note?: string }>> = {
  general: {
    keys: [
      "updateCheck",
      "volumeFeedback",
      "unmuteOnVolumeChange",
      "volumeFade",
      "volumeFadeMs",
      "backgroundMute",
      "backgroundLowerPercent",
      "wheelStep",
      "wheelOsd",
      "wheelFeedback",
      "wheelFeedbackQuietWhenPlaying",
      // 不含引用的“滚轮调节总音量”：按键归快捷键页恢复，这里恢复会悄悄清掉。
    ],
    note: t.settings.resetPageNotes.general,
  },
  appearance: {
    keys: [
      "theme",
      "font",
      "accent",
      "corners",
      "fontScale",
      "density",
      "windowWidth",
      "windowMinHeightPercent",
      "windowMaxHeightPercent",
      "sliderStyle",
      "sliderTrack",
      "sliderFollowCorners",
      "sliderPressMorph",
      "textOverflow",
    ],
  },
  main: {
    keys: [
      "showTitle",
      "showSceneButton",
      "showGroupButton",
      "showPinButton",
      "showSettingsButton",
      "panelDrag",
      "showMasterTitle",
      "masterAtBottom",
      "showAppNames",
      "showPlayingIcon",
      "showAppInfo",
      "appsReversed",
    ],
  },
  animation: {
    keys: ["popupDirection", "popupStyle", "popupSpeed", "popupGuard", "bounce", "motion", "animationFps"],
  },
  outputs: {
    keys: [
      "outputRow",
      "outputButtonStyle",
      "outputButtonName",
      "outputButtonIcon",
      "outputMoreButton",
    ],
    note: t.settings.resetPageNotes.outputs,
  },
  apps: { keys: ["recordAppHistory"] },
  amp: { keys: ["ampMode", "ampAllowExtended", "ampLimiter", "ampDuckPercent", "reduceMode"] },
  tray: {
    keys: [
      "trayStyle",
      "trayColor",
      "taskbarWheel",
    ],
  },
  shortcuts: {
    keys: [
      "shortcutToggleWindow",
      "shortcutOpenSettings",
      "shortcutNextOutput",
      "shortcutVolumeUp",
      "shortcutVolumeDown",
      "shortcutToggleMute",
      "shortcutToggleMic",
      "wheelModifierMaster",
      "wheelModifierApp",
    ],
    note: t.settings.resetPageNotes.shortcuts,
  },
  advanced: {
    keys: [
      "windowPolicy",
      "smartReleaseSeconds",
      "prewarmOnHover",
      "prewarmDelayMs",
      "hardwareAcceleration",
      "loadTimeoutSeconds",
    ],
  },
};

/** 页面标题右侧的“恢复默认”。本页已是默认设置时置灰（不隐藏，免得找不到）。 */
function ResetPageButton({
  page,
  changed,
  onClick,
}: {
  page: string;
  changed: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip content={changed ? fmt(t.settings.resetPageLabel, { page }) : t.settings.resetPageNone}>
      <LinkButton
        // 用 aria-disabled 而不是 disabled：禁用的按钮收不到悬停，看不到原因。
        aria-disabled={!changed}
        onClick={() => changed && onClick()}
        className="inline-flex shrink-0 items-center gap-1 px-1 text-xs"
      >
        <RotateCcw size={12} aria-hidden className="shrink-0" />
        {t.settings.resetPage}
      </LinkButton>
    </Tooltip>
  );
}

type PageKey =
  | "general"
  | "appearance"
  | "main"
  | "animation"
  | "outputs"
  | "apps"
  | "amp"
  | "tray"
  | "shortcuts"
  | "advanced"
  | "about";

/** 左侧目录，顺序即显示顺序。按设置的对象分组：想改什么就去哪一页。 */
const PAGES: { key: PageKey; label: string; icon: LucideIcon }[] = [
  { key: "general", label: t.settings.pages.general, icon: SlidersHorizontal },
  { key: "appearance", label: t.settings.pages.appearance, icon: Palette },
  { key: "main", label: t.settings.pages.main, icon: AppWindow },
  { key: "animation", label: t.settings.pages.animation, icon: Clapperboard },
  { key: "outputs", label: t.common.outputDevices, icon: Speaker },
  { key: "apps", label: t.settings.pages.apps, icon: LayoutGrid },
  { key: "amp", label: t.amp.page, icon: Zap },
  { key: "tray", label: t.settings.pages.tray, icon: PanelBottom },
  { key: "shortcuts", label: t.settings.pages.shortcuts, icon: Keyboard },
  { key: "advanced", label: t.settings.pages.advanced, icon: Wrench },
  { key: "about", label: t.settings.pages.about, icon: Info },
];

/**
 * 设置页，在单独的设置窗口中显示（见 src-tauri/src/settings_window.rs）：左侧目录，
 * 右侧为当前一页，内容超出时滚动。每页分成几张卡片，依赖上一项的设置缩进挂在它下面。
 */
export function SettingsPage({
  onClose,
  onQuickStart,
}: {
  onClose: () => void;
  /** “关于”页重新打开快速入门。 */
  onQuickStart: () => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const error = useSettingsStore((s) => s.error);
  const save = useSettingsStore((s) => s.save);
  const preview = useSettingsStore((s) => s.preview);
  const deleteScene = useSettingsStore((s) => s.deleteScene);
  const isPage = (key: unknown): key is PageKey => PAGES.some((p) => p.key === key);
  // 打开时可以指定先显示哪一页（主窗口右键“打开设备列表”），已打开时由事件切换。
  const [page, setPage] = useState<PageKey>(() =>
    isPage(window.__SETTINGS_PAGE__) ? window.__SETTINGS_PAGE__ : "general",
  );
  useEffect(() => {
    const unlisten = events.settingsPage.listen((e) => isPage(e.payload.page) && setPage(e.payload.page));
    return () => void unlisten.then((fn) => fn());
  }, []);
  const update = useUpdateStatus();
  /** 有新版本且没有关闭更新提醒：目录的“关于”右侧显示“新版本”。 */
  const updateNotice = !!settings?.updateCheck && !!update?.available;
  const [refreshRate, setRefreshRate] = useState<number | null>(null);
  /** 本次在设置页改过“硬件加速”，提示需要重启。 */
  const [restartNeeded, setRestartNeeded] = useState(false);
  useEffect(() => {
    commands.getRefreshRate().then(setRefreshRate);
  }, []);
  // Esc：焦点在右侧页面里时先回到左侧导航，再按一次关闭设置窗口。对话框、下拉框、录入快捷键、拖动常用设备、
  // 进入了的设置项（见 src/lib/keyboard-nav.ts）由它们先处理（阻止冒泡或标记已处理），输入框里只取消输入。
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTextInput(e.target)) return;
      if (e.target instanceof Node && contentRef.current?.contains(e.target)) {
        navRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.focus();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  // 用键盘在左侧导航选中页面后，焦点进入页面的第一项。等新页面渲染完再移，所以先记下。
  const focusPanel = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusPanel.current) return;
    const frame = requestAnimationFrame(() => {
      focusPanel.current = false;
      if (panelRef.current) focusFirstCard(panelRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [page]);

  /** 某项是否为默认值；默认值尚未读取时视为默认，不显示“恢复默认”。 */
  const isDefault = <K extends keyof NonNullable<typeof settings>>(key: K) =>
    !settings || !defaults || settings[key] === defaults[key];
  const reset = <K extends keyof NonNullable<typeof settings>>(key: K) =>
    defaults && save({ [key]: defaults[key] });
  const current = PAGES.find((p) => p.key === page) ?? PAGES[0];
  const pageDefaults = PAGE_DEFAULTS[page];
  const pageChanged =
    !!settings && !!defaults && !!pageDefaults?.keys.some((key) => settings[key] !== defaults[key]);
  const [confirmingReset, setConfirmingReset] = useState(false);
  // 页面滚到顶或底后还往外滚：右侧内容在滚动区里弹。
  const pageRef = useRef<HTMLDivElement>(null);
  const onPageWheel = useOverscrollBounce(pageRef);
  /** 把本页的设置恢复为默认值，一次保存。 */
  const resetPage = () => {
    setConfirmingReset(false);
    if (!settings || !defaults || !pageDefaults) return;
    // 硬件加速重启后才生效，与单独修改这一项时一样提示。
    const hardware = pageDefaults.keys.includes("hardwareAcceleration");
    if (hardware && settings.hardwareAcceleration !== defaults.hardwareAcceleration) {
      setRestartNeeded(true);
    }
    void save(Object.fromEntries(pageDefaults.keys.map((key) => [key, defaults[key]])));
  };

  const content = (s: NonNullable<typeof settings>) => {
    switch (page) {
      case "general":
        return <GeneralSettings />;
      case "appearance":
        return <AppearanceSettings />;
      case "main":
        return <MainWindowSettings onOpenOutputs={() => setPage("outputs")} />;
      case "animation":
        return <AnimationSettings refreshRate={refreshRate} />;
      case "outputs":
        return <OutputSettings />;
      case "apps": {
        return (
          <>
            <AppsSettings />
            <SettingsGroup>
              <SettingRow
                icon={History}
                title={t.settings.recordAppHistory}
                description={t.settings.recordAppHistoryDescription}
                isDefault={isDefault("recordAppHistory")}
                onReset={() => reset("recordAppHistory")}
              >
                <Switch
                  label={t.settings.recordAppHistory}
                  checked={s.recordAppHistory}
                  onChange={(recordAppHistory) => save({ recordAppHistory })}
                />
              </SettingRow>
            </SettingsGroup>
            <SettingsGroup label={t.main.scenes}>
              <SettingsCard>
                {s.scenes.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t.settings.scenesEmpty}</p>
                ) : (
                  <SavedAppList
                    apps={s.scenes.map((scene) => ({
                      appId: scene.id,
                      name: fmt(t.settings.sceneSummary, { name: scene.name, count: scene.apps.length }),
                    }))}
                    actionLabel={t.common.delete}
                    onAction={(sceneId) => void deleteScene(sceneId)}
                  />
                )}
              </SettingsCard>
            </SettingsGroup>
          </>
        );
      }
      case "amp":
        return <AmpSettings />;
      case "tray":
        return (
          <>
            <SettingsGroup label={t.settings.groups.trayIcon}>
              <TrayStyleSetting />
              <TrayColorSetting
                value={s.trayColor}
                isDefault={isDefault("trayColor")}
                onReset={() => reset("trayColor")}
                onChange={(trayColor) => save({ trayColor })}
                onPreview={(trayColor) => preview({ trayColor })}
              />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.wheel}>
              <TaskbarWheelSetting />
            </SettingsGroup>
          </>
        );
      case "shortcuts":
        return (
          <>
            <SettingsGroup>
              <ShortcutSettings onOpenOutputs={() => setPage("outputs")} />
            </SettingsGroup>
            <SettingsGroup label={t.settings.groups.wheelModifier}>
              <WheelModifierSettings />
            </SettingsGroup>
          </>
        );
      case "advanced":
        return (
          <AdvancedSettings restartNeeded={restartNeeded} onRestartNeeded={() => setRestartNeeded(true)} />
        );
      case "about":
        return <AboutPage onQuickStart={onQuickStart} />;
    }
  };

  return (
    <div className="relative flex h-full flex-col">
      {/* 按住标题栏空白处可以拖动窗口（子元素要各自标上才算）。 */}
      <header
        data-tauri-drag-region
        className="flex shrink-0 items-center justify-between gap-1 pt-3 pr-2 pb-1 pl-4"
      >
        <h1 data-tauri-drag-region className="text-sm font-semibold">
          {t.common.settings}
        </h1>
        {/* 不在 Tab 顺序里：打开设置后第一次 Tab 就到左侧导航；键盘用 Esc 关闭。 */}
        <IconButton label={t.common.closeSettings} onClick={onClose} tabIndex={-1}>
          <X size={16} />
        </IconButton>
      </header>
      {/* minmax(0, 1fr)：右侧内容不会被过长的文字（如设备名）撑宽，超出时在行内截断。 */}
      <div className="grid min-h-0 flex-1 grid-cols-[9.25rem_minmax(0,1fr)]">
        <nav
          ref={navRef}
          role="tablist"
          aria-label={t.settings.nav}
          aria-orientation="vertical"
          className="flex flex-col gap-0.5 px-2 pt-1 pb-3"
        >
          {PAGES.map((item) => {
            const selected = item.key === page;
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={selected}
                // Tab 顺序里只有选中的一项，Tab 直接进入右侧页面；↑ / ↓ 在页面之间移动焦点，
                // Enter / 空格打开页面并进入它的第一项（见 src/lib/keyboard-nav.ts）。
                tabIndex={selected ? 0 : -1}
                data-nav="page"
                data-nav-focus
                aria-controls="settings-panel"
                onClick={(e) => {
                  if (e.detail !== 0) return setPage(item.key);
                  if (selected) {
                    if (panelRef.current) focusFirstCard(panelRef.current);
                    return;
                  }
                  focusPanel.current = true;
                  setPage(item.key);
                }}
                className={cn(
                  "relative isolate flex h-8.5 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  selected ? "bg-accent font-semibold" : "hover:bg-accent/60",
                )}
              >
                <Ripple />
                {/* 选中项左侧的强调色竖条，与 Win11 设置一致。 */}
                {selected && (
                  <span
                    aria-hidden
                    className="absolute top-2.5 bottom-2.5 left-0 w-0.75 rounded-full bg-primary"
                  />
                )}
                <Icon
                  size={16}
                  aria-hidden
                  className={cn("shrink-0", selected ? "text-primary" : "text-muted-foreground")}
                />
                <OverflowText>{item.label}</OverflowText>
                {item.key === "about" && updateNotice && (
                  <span className="ml-auto shrink-0 rounded-full bg-primary px-1.5 text-2xs leading-4 font-normal text-primary-foreground">
                    {t.about.updateBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div ref={contentRef} className="flex min-h-0 min-w-0 flex-col border-l border-border">
          {/* 放不下时右侧的按钮整体换到下一行，标题不被截断。 */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 pt-1 pr-3 pb-1 pl-4">
            <h2 className="shrink-0 text-lg font-semibold">{current.label}</h2>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {page === "outputs" && <SystemSoundLinks />}
              {pageDefaults && (
                <ResetPageButton
                  page={current.label}
                  changed={pageChanged}
                  onClick={() => setConfirmingReset(true)}
                />
              )}
            </span>
          </div>
          {/* 以页面为 key：切换时滚动位置回到顶部，并播放淡入动画。 */}
          <div
            key={page}
            ref={panelRef}
            id="settings-panel"
            role="tabpanel"
            aria-label={current.label}
            onWheel={onPageWheel}
            className="scroll-area min-h-0 flex-1 overflow-y-auto motion-safe:animate-page-in"
          >
            <div
              ref={pageRef}
              className={cn("flex min-w-0 flex-col pr-2 pb-4 pl-3", STRETCH_Y_CLASS)}
            >
              {settings && content(settings)}
              {error && <p className="mt-2 px-1 text-xs text-destructive">{error}</p>}
            </div>
          </div>
        </div>
      </div>
      <UndoToast />
      {confirmingReset && pageDefaults && (
        <ConfirmDialog
          title={fmt(t.settings.resetPageTitle, { page: current.label })}
          confirmLabel={t.settings.resetPage}
          cancelLabel={t.common.cancel}
          onConfirm={resetPage}
          onCancel={() => setConfirmingReset(false)}
        >
          <p>{t.settings.resetPageBody}</p>
          {pageDefaults.note && <p>{pageDefaults.note}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
