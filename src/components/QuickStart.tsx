import {
  ALargeSmall,
  AppWindow,
  ArrowDownToLine,
  ArrowUpDown,
  Bell,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Feather,
  FolderClosed,
  GitCommitHorizontal,
  GripVertical,
  Keyboard,
  Lightbulb,
  type LucideIcon,
  MoonStar,
  MousePointerClick,
  PanelTop,
  Monitor,
  Mouse,
  Pin,
  Rows3,
  Shapes,
  SlidersVertical,
  Speaker,
  SquareRoundCorner,
  SunMoon,
  Tag,
  Volume2,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { commands, type Settings_Serialize } from "@/bindings";
import { AmpSettings } from "@/components/AmpSettings";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { OutputSettings } from "@/components/OutputSettings";
import { OverflowText } from "@/components/OverflowText";
import { PresetSetting, presetName } from "@/components/PresetSetting";
import { RichText } from "@/components/RichText";
import { Ripple } from "@/components/Ripple";
import {
  NotchSlider,
  NumberInput,
  PresetSlider,
  Select,
  SettingRow,
  SettingsCard,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import {
  AccentSetting,
  AutostartSetting,
  BackgroundMuteSetting,
  CORNERS,
  DENSITIES,
  FONT_SCALE_PRESETS,
  FONT_SCALE_RANGE,
  MAX_WHEEL_STEP,
  MIN_WHEEL_STEP,
  PERCENT_STEP,
  THEMES,
  TRAY_STYLES,
  TrayColorSetting,
  UpdateCheckSetting,
  WHEEL_STEP_PRESETS,
  WidthSetting,
} from "@/components/SettingsPage";
import {
  AppCardPreview,
  MasterCardPreview,
  SliderStylePreview,
  TitleBarPreview,
} from "@/components/SettingPreviews";
import { ShortcutSettings, shortcutCount, WheelModifierSettings } from "@/components/ShortcutSettings";
import { STRETCH_Y_CLASS, useOverscrollBounce } from "@/lib/elastic";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { useSettingsStore } from "@/stores/settings";
import { reducedMotion } from "@/lib/motion";

type Feature = "main" | "output" | "wheel" | "shortcuts" | "amp" | "reduce" | "background";
type Step = "welcome" | "features" | Feature | "done";

/**
 * “选择功能”一步可以勾选的功能，顺序即后面各步的顺序。`on`：没动过勾选时按当前设置默认勾上
 * （已开着的功能；主窗口样式和滚轮一直勾上）。
 */
const FEATURES: { key: Feature; icon: LucideIcon; title: string; hint: string; on: (s: Settings_Serialize) => boolean }[] = [
  { key: "main", icon: AppWindow, title: t.quickstart.pick.main, hint: t.quickstart.pick.mainHint, on: () => true },
  {
    key: "output",
    icon: Speaker,
    title: t.quickstart.pick.output,
    hint: t.quickstart.pick.outputHint,
    on: (s) => s.outputRow === "favorites",
  },
  { key: "wheel", icon: Mouse, title: t.quickstart.pick.wheel, hint: t.quickstart.pick.wheelHint, on: () => true },
  {
    key: "shortcuts",
    icon: Keyboard,
    title: t.quickstart.pick.shortcuts,
    hint: t.quickstart.pick.shortcutsHint,
    on: (s) => shortcutCount(s) > 0,
  },
  { key: "amp", icon: Zap, title: t.quickstart.features.amp, hint: t.quickstart.features.ampHint, on: (s) => s.ampEnabled },
  {
    key: "reduce",
    icon: Feather,
    title: t.quickstart.features.reduce,
    hint: t.quickstart.features.reduceHint,
    on: (s) => s.reduceEnabled,
  },
  {
    key: "background",
    icon: MoonStar,
    title: t.background.enable,
    hint: t.background.description,
    on: (s) => s.backgroundMute,
  },
];

/**
 * 快速入门：设置中没有记下看过（`quickstartDone`）时，启动后在设置窗口中显示（见 src-tauri/src/settings_window.rs），
 * 关闭后记为看过；之后可在“关于”页重新打开。
 * 第 1 步托盘图标与外观，第 2 步勾选功能，之后每个勾选的功能一步，最后是完成。没勾选的功能保持原样，只是跳过。
 * 改的就是设置，立即保存生效，旁边的主窗口和托盘图标随之变化，所以不另做预览。
 * 关闭、跳过都保留已经改过的设置；点“开始使用”时记下开机自启的选择，之后启动不再询问。
 */
export function QuickStart({ onClose }: { onClose: () => void }) {
  const settings = useSettingsStore((s) => s.settings);
  const [index, setIndex] = useState(0);
  const pageRef = useRef<HTMLDivElement>(null);
  const onPageWheel = useOverscrollBounce(pageRef);
  // 勾选的功能。没动过时跟着当前设置；一换步骤就记下，之后在某一步关掉功能，这一步也不会从步骤条上消失。
  const [picked, setPicked] = useState<Feature[] | null>(null);
  const chosen = picked ?? (settings ? FEATURES.filter((f) => f.on(settings)).map((f) => f.key) : []);
  const featureSteps = (keys: Feature[]) => FEATURES.filter((f) => keys.includes(f.key)).map((f) => f.key);
  const steps: Step[] = ["welcome", "features", ...featureSteps(chosen), "done"];
  const step = steps[index] ?? "done";
  const last = index === steps.length - 1;
  const go = (i: number) => {
    setPicked(chosen);
    setIndex(i);
  };
  const toggle = (key: Feature) =>
    setPicked(chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key]);
  /** 主窗口样式里“跳转到输出设备设置”：没勾选时勾上，跳到那一步。 */
  const openOutputs = () => {
    const next = chosen.includes("output") ? chosen : [...chosen, "output" as const];
    setPicked(next);
    setIndex(2 + featureSteps(next).indexOf("output"));
  };

  const finish = async () => {
    await commands.setAutostart(await commands.getAutostart());
    onClose();
  };

  return (
    <div className="flex h-full flex-col">
      {/* 按住标题栏空白处可以拖动窗口（子元素要各自标上才算）。 */}
      <header
        data-tauri-drag-region
        className="flex shrink-0 items-center justify-between gap-1 pt-3 pr-2 pb-1 pl-4"
      >
        <h1 data-tauri-drag-region className="text-sm font-semibold">
          {t.quickstart.title}
        </h1>
        <IconButton label={t.quickstart.close} onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <StepBar steps={steps} index={index} onSelect={go} />
      {/* 以步骤为 key：切换时滚动位置回到顶部，并播放淡入动画。 */}
      {/* 滚到头后还往外滚时回弹，同设置页。 */}
      <div
        key={step}
        onWheel={onPageWheel}
        className="scroll-area min-h-0 flex-1 overflow-y-auto motion-safe:animate-page-in"
      >
        <div ref={pageRef} className={cn("flex min-w-0 flex-col pr-2 pb-4 pl-4", STRETCH_Y_CLASS)}>
          <StepContent step={step} chosen={chosen} onToggle={toggle} onOpenOutputs={openOutputs} />
        </div>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-3">
        {!last && (
          <button
            type="button"
            onClick={onClose}
            className="relative isolate rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Ripple />
            {t.quickstart.skip}
          </button>
        )}
        <span className="flex-1" />
        {index > 0 && <FooterButton onClick={() => go(index - 1)}>{t.quickstart.prev}</FooterButton>}
        <FooterButton primary onClick={() => (last ? void finish() : go(index + 1))}>
          {last ? t.quickstart.finish : t.quickstart.next}
        </FooterButton>
      </footer>
    </div>
  );
}

/** 每块的填充时长；一次跨过多块时（点击后面的步骤）逐块依次填充，每块晚这么久开始。 */
const FILL_MS = 220;

/**
 * 步骤条：每步一块，已到达的块填上强调色，文字在色块上。前进时强调色从左往右铺进下一块，
 * 后退时从右往左退出。系统开启“减少动画”时直接切换。
 * 各块按文字长短分宽度：功能全选时有 10 块，平分时长的名称放不下。
 */
function StepBar({
  steps,
  index,
  onSelect,
}: {
  steps: Step[];
  index: number;
  onSelect: (index: number) => void;
}) {
  // 上一次的步骤：据此算出这次要变化的是哪几块、各自的先后顺序。
  const previous = useRef(index);
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  // 强调色铺到当前步骤一半时，文字回弹一下（打开时不播放）。
  // 要在下面更新 `previous` 之前执行。
  useEffect(() => {
    if (index === previous.current) return;
    if (reducedMotion()) return;
    labels.current[index]?.animate([{}, { transform: "scale(1.18)" }, {}], {
      duration: 450,
      delay: delay(index) + FILL_MS / 2,
      easing: "cubic-bezier(0.3, 1.45, 0.5, 1)",
    });
  }, [index]);
  useEffect(() => {
    previous.current = index;
  }, [index]);
  const from = previous.current;
  /** 第 i 块开始变化前等待的时间：离起点越远越晚。 */
  const delay = (i: number) =>
    index > from && i > from && i <= index
      ? (i - from - 1) * FILL_MS
      : index < from && i > index && i <= from
        ? (from - i) * FILL_MS
        : 0;

  return (
    <nav aria-label={t.quickstart.title} className="flex shrink-0 gap-1 px-4 pt-1 pb-3">
      {steps.map((key, i) => {
        const filled = i <= index;
        const style = { transitionDelay: `${delay(i)}ms`, transitionDuration: `${FILL_MS}ms` };
        return (
          <button
            key={key}
            type="button"
            aria-current={i === index ? "step" : undefined}
            onClick={() => onSelect(i)}
            // 多算一个字，留给左右内边距。
            style={{ flexGrow: t.quickstart.steps[key].length + 1 }}
            className={cn(
              "relative isolate flex h-7 min-w-0 basis-0 items-center justify-center overflow-hidden px-1 text-xs",
              // 只有两端是圆角，整条看起来是一根分段的进度条。
              "first:rounded-l-md last:rounded-r-md",
              "bg-muted-foreground/12 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none",
              !filled && "hover:bg-muted-foreground/20",
            )}
          >
            <span
              aria-hidden
              style={style}
              className={cn(
                "absolute inset-0 -z-10 bg-primary motion-safe:transition-transform motion-safe:ease-out",
                // 前进时从左边铺开，后退时向左收回。
                "origin-left",
                filled ? "scale-x-100" : "scale-x-0",
              )}
            />
            <span
              ref={(el) => {
                labels.current[i] = el;
              }}
              style={style}
              className={cn(
                "min-w-0 motion-safe:transition-colors",
                filled ? "text-primary-foreground" : "text-muted-foreground",
                i === index && "font-semibold",
              )}
            >
              <OverflowText>{t.quickstart.steps[key]}</OverflowText>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function FooterButton({
  primary,
  onClick,
  children,
}: {
  primary?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "relative isolate h-8 rounded-md px-4 text-sm",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none",
        primary
          ? "bg-primary font-medium text-primary-foreground hover:bg-primary/90"
          : "border border-border bg-card hover:bg-accent",
      )}
    >
      <Ripple />
      {children}
    </button>
  );
}

/** 每一步的标题，说明放在下面第一行（见 `Lead`）。 */
function Heading2({ title, lead }: { title: string; lead: string }) {
  return (
    <>
      <h2 className="px-1 text-lg font-semibold">
        <RichText text={title} />
      </h2>
      <Lead text={lead} />
    </>
  );
}

/**
 * 一段说明：强调色的浅底、左侧竖条和灯泡图标，比设置项更醒目。
 * 文案中的 `\n` 换行（与“关于”页的赞助文案相同）；多行时灯泡对齐第一行。
 */
function Lead({ text }: { text: string }) {
  return (
    <p className="relative mt-1.5 flex items-start gap-2.5 overflow-hidden rounded-lg border border-primary/35 bg-primary/10 py-2.5 pr-3.5 pl-4 font-medium">
      <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-primary" />
      <Lightbulb size={18} aria-hidden className="mt-px shrink-0 text-primary" />
      <span className="min-w-0 leading-relaxed whitespace-pre-line">
        <RichText text={text} />
      </span>
    </p>
  );
}

/** “细调”：默认收起的一组设置，点标题展开（高度动画同子设置）。 */
function MoreSettings({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mt-4 flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          "relative isolate flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-xs font-semibold hover:bg-accent",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        <Ripple />
        {t.quickstart.moreSettings}
        <ChevronDown
          size={14}
          aria-hidden
          className={cn("text-muted-foreground motion-safe:transition-transform", open && "rotate-180")}
        />
      </button>
      <Expand open={open} fitWindow={false}>
        <div className="flex flex-col gap-0.75 pt-1.5">{children}</div>
      </Expand>
    </section>
  );
}

function StepContent({
  step,
  chosen,
  onToggle,
  onOpenOutputs,
}: {
  step: Step;
  chosen: Feature[];
  onToggle: (key: Feature) => void;
  onOpenOutputs: () => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  const preview = useSettingsStore((s) => s.preview);
  if (!settings) return null;
  const s = settings;

  switch (step) {
    // 第一页：把托盘图标放到任务栏上，再选外观和托盘图标样式。
    case "welcome":
      return (
        <>
          <Heading2 title={t.quickstart.welcome} lead={t.quickstart.trayLead} />
          <TrayStep />
          <SettingsGroup>
            <SettingRow icon={SunMoon} title={t.settings.theme}>
              <NotchSlider
                label={t.settings.theme}
                value={s.theme}
                options={THEMES}
                onChange={(theme) => save({ theme })}
              />
            </SettingRow>
            <AccentSetting
              value={s.accent}
              onChange={(accent) => save({ accent })}
              onPreview={(accent) => preview({ accent })}
            />
          </SettingsGroup>
          <SettingsGroup label={t.settings.groups.trayIcon}>
            <SettingRow icon={Shapes} title={t.settings.trayStyle}>
              <Select
                label={t.settings.trayStyleLabel}
                value={s.trayStyle}
                options={TRAY_STYLES}
                onChange={(trayStyle) => save({ trayStyle })}
              />
            </SettingRow>
            <TrayColorSetting
              value={s.trayColor}
              onChange={(trayColor) => save({ trayColor })}
              onPreview={(trayColor) => preview({ trayColor })}
            />
          </SettingsGroup>
        </>
      );
    case "features":
      return (
        <>
          <Heading2 title={t.quickstart.featuresTitle} lead={t.quickstart.featuresLead} />
          <div role="group" aria-label={t.quickstart.featuresTitle} className="mt-2.5 grid grid-cols-2 gap-2">
            {FEATURES.map(({ key, icon: Icon, title, hint }) => {
              const on = chosen.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onToggle(key)}
                  // ↑ / ↓ 在功能卡片之间移动（见 src/lib/keyboard-nav.ts），焦点就在卡片本身。
                  data-nav="feature"
                  data-nav-focus
                  className={cn(
                    "relative isolate flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left motion-safe:transition-colors",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    on ? "border-primary bg-primary/10" : "border-border bg-card hover:bg-accent",
                  )}
                >
                  <Ripple />
                  <Icon
                    size={18}
                    aria-hidden
                    className={cn("mt-px shrink-0", on ? "text-primary" : "text-muted-foreground")}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium">
                      <RichText text={title} />
                    </span>
                    <span className="text-xs leading-relaxed text-muted-foreground">{hint}</span>
                  </span>
                  <CheckMark on={on} />
                </button>
              );
            })}
          </div>
          {/* 没有设置项的功能：只说明用法，不能勾选，不占步骤。 */}
          <SettingsGroup label={t.quickstart.ready}>
            <p className="px-1 pb-1 text-xs text-muted-foreground">
              <RichText text={t.quickstart.readyHint} />
            </p>
            {READY.map(({ icon, title, hint }) => (
              <SettingRow key={title} icon={icon} title={title} description={hint} />
            ))}
          </SettingsGroup>
        </>
      );
    // 预设下面先放窗口宽度和滑块样式（最影响观感，2026-12-12 用户要求），再是几个示例卡片；
    // 圆角、字号、密度等收进“细调”，需要时再展开。
    case "main":
      return (
        <>
          <Heading2 title={t.quickstart.pick.main} lead={t.quickstart.mainLead} />
          <PresetSetting />
          {/* 这几项的写法与设置页相同。 */}
          <SettingsGroup>
            <WidthSetting
              value={s.windowWidth}
              defaultValue={defaults?.windowWidth}
              onCommit={(windowWidth) => save({ windowWidth })}
            />
            <SettingRow
              icon={GitCommitHorizontal}
              title={t.settings.sliderStyle}
              below={
                <SliderStylePreview
                  value={s.sliderStyle}
                  followCorners={s.sliderFollowCorners}
                  onChange={(sliderStyle) => save({ sliderStyle })}
                />
              }
            />
          </SettingsGroup>
          <SettingsGroup>
            <SettingRow
              icon={PanelTop}
              title={t.settings.titleBarCard}
              description={t.settings.titleBarCardDescription}
              below={
                <TitleBarPreview
                  s={s}
                  onChange={(patch) => {
                    // 与设置页相同：隐藏后无法再取消定住，先恢复为自动隐藏。
                    if (patch.showPinButton === false) void commands.setPinMode("normal");
                    void save(patch);
                  }}
                />
              }
            />
            <SettingRow
              icon={Volume2}
              title={t.settings.masterCard}
              description={t.settings.masterCardDescription}
              below={
                <MasterCardPreview
                  showTitle={s.showMasterTitle}
                  outputRow={s.outputRow}
                  hasFavorites={s.favoriteOutputs.length > 0}
                  onChange={(patch) => void save(patch)}
                  onOpenOutputs={onOpenOutputs}
                />
              }
            />
            <SettingRow
              icon={Tag}
              title={t.settings.appCard}
              description={t.settings.appCardDescription}
              below={
                <AppCardPreview
                  name={s.showAppNames}
                  playing={s.showPlayingIcon}
                  info={s.showAppInfo}
                  onChange={(patch) => void save(patch)}
                />
              }
            />
          </SettingsGroup>
          <MoreSettings>
            <SettingRow icon={SquareRoundCorner} title={t.settings.corners} help={t.settings.cornersHelp}>
              <NotchSlider
                label={t.settings.corners}
                value={s.corners}
                options={CORNERS}
                onChange={(corners) => save({ corners })}
              />
            </SettingRow>
            <SettingRow
              icon={ALargeSmall}
              title={t.settings.fontScale}
              help={t.settings.fontScaleHelp}
              below={
                <PresetSlider
                  label={t.settings.fontScale}
                  value={s.fontScale}
                  presets={FONT_SCALE_PRESETS}
                  onChange={(fontScale) => fontScale !== null && save({ fontScale })}
                />
              }
            >
              <span className="flex items-center gap-1.5">
                <NumberInput
                  label={fmt(t.settings.sizeInput, {
                    title: t.settings.fontScale,
                    min: FONT_SCALE_RANGE[0],
                    max: FONT_SCALE_RANGE[1],
                    unit: "%",
                  })}
                  value={s.fontScale}
                  min={FONT_SCALE_RANGE[0]}
                  max={FONT_SCALE_RANGE[1]}
                  step={PERCENT_STEP}
                  onCommit={(fontScale) => fontScale !== null && save({ fontScale })}
                />
                %
              </span>
            </SettingRow>
            <SettingRow icon={Rows3} title={t.settings.density} help={t.settings.densityHelp}>
              <NotchSlider
                label={t.settings.density}
                value={s.density}
                options={DENSITIES}
                onChange={(density) => save({ density })}
              />
            </SettingRow>
            <SettingRow icon={ArrowDownToLine} title={t.settings.masterAtBottom}>
              <Switch
                label={t.settings.masterAtBottom}
                checked={s.masterAtBottom}
                onChange={(masterAtBottom) => save({ masterAtBottom })}
              />
            </SettingRow>
            <SettingRow icon={ArrowUpDown} title={t.settings.appsReversed} help={t.settings.appsReversedHelp}>
              <Switch
                label={t.settings.appsReversed}
                checked={s.appsReversed}
                onChange={(appsReversed) => save({ appsReversed })}
              />
            </SettingRow>
          </MoreSettings>
        </>
      );
    // 与设置页“输出设备”相同：快捷切换（含按钮样式）和设备列表，点亮星标后主窗口立即出现按钮。
    case "output":
      return (
        <>
          <Heading2 title={t.quickstart.pick.output} lead={t.quickstart.outputLead} />
          <OutputSettings />
        </>
      );
    case "wheel":
      return (
        <>
          <Heading2 title={t.quickstart.pick.wheel} lead={t.quickstart.wheelLead} />
          <SettingsGroup>
            <SettingRow
              icon={Mouse}
              title={t.settings.taskbarWheel}
              description={t.settings.taskbarWheelDescription}
              help={t.settings.taskbarWheelHelp}
            >
              <Switch
                label={t.settings.taskbarWheel}
                checked={s.taskbarWheel}
                onChange={(taskbarWheel) => save({ taskbarWheel })}
              />
            </SettingRow>
            <SettingRow
              icon={SlidersVertical}
              title={t.settings.wheelStep}
              below={
                <PresetSlider
                  label={t.settings.wheelStepLabel}
                  value={s.wheelStep}
                  presets={WHEEL_STEP_PRESETS}
                  onChange={(wheelStep) => wheelStep !== null && save({ wheelStep })}
                />
              }
            >
              <span className="flex items-center gap-1.5">
                <NumberInput
                  label={t.settings.wheelStepLabel}
                  value={s.wheelStep}
                  min={MIN_WHEEL_STEP}
                  max={MAX_WHEEL_STEP}
                  step={1}
                  onCommit={(wheelStep) => wheelStep !== null && save({ wheelStep })}
                />
                %
              </span>
            </SettingRow>
            <SettingRow icon={Monitor} title={t.settings.wheelOsd} help={t.settings.wheelOsdHelp}>
              <Switch
                label={t.settings.wheelOsd}
                checked={s.wheelOsd}
                onChange={(wheelOsd) => save({ wheelOsd })}
              />
            </SettingRow>
            {/* 与设置页“托盘与任务栏 › 滚轮”相同：开启提示音后展开子设置。 */}
            <SettingRow
              icon={Bell}
              title={t.settings.wheelFeedback}
              sub={
                s.wheelFeedback && (
                  <SubSettings>
                    <SettingRow title={t.settings.quietWhenPlaying}>
                      <Switch
                        label={t.settings.quietWhenPlayingLabel}
                        checked={s.wheelFeedbackQuietWhenPlaying}
                        onChange={(wheelFeedbackQuietWhenPlaying) =>
                          save({ wheelFeedbackQuietWhenPlaying })
                        }
                      />
                    </SettingRow>
                  </SubSettings>
                )
              }
            >
              <Switch
                label={t.settings.wheelFeedback}
                checked={s.wheelFeedback}
                onChange={(wheelFeedback) => save({ wheelFeedback })}
              />
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup label={t.settings.groups.wheelModifier}>
            <WheelModifierSettings />
          </SettingsGroup>
        </>
      );
    case "shortcuts":
      return (
        <>
          <Heading2 title={t.quickstart.shortcutsTitle} lead={t.quickstart.shortcutsLead} />
          <SettingsGroup>
            <ShortcutSettings hideNextOutput />
          </SettingsGroup>
        </>
      );
    // 增幅器、音量减小、后台静音：与设置页相同，开关保持当前状态，由用户自己打开（增幅器照常先确认）。
    case "amp":
      return (
        <>
          <Heading2 title={t.quickstart.features.amp} lead={t.quickstart.ampLead} />
          <AmpSettings only="boost" />
        </>
      );
    case "reduce":
      return (
        <>
          <Heading2 title={t.quickstart.features.reduce} lead={t.quickstart.reduceLead} />
          <AmpSettings only="reduce" />
        </>
      );
    case "background":
      return (
        <>
          <Heading2 title={t.background.enable} lead={t.quickstart.backgroundLead} />
          <SettingsGroup>
            <BackgroundMuteSetting />
          </SettingsGroup>
        </>
      );
    case "done":
      return (
        <>
          <Heading2 title={t.quickstart.doneTitle} lead={t.quickstart.doneLead} />
          <Summary s={s} chosen={chosen} />
          <SettingsGroup>
            <AutostartSetting />
            <UpdateCheckSetting />
          </SettingsGroup>
        </>
      );
  }
}

/** “直接可用”：没有设置项的功能，各一句话说明用法。 */
const READY: { icon: LucideIcon; title: string; hint: string }[] = [
  { icon: Pin, title: t.quickstart.features.pin, hint: t.quickstart.features.pinHint },
  { icon: GripVertical, title: t.quickstart.features.drag, hint: t.quickstart.features.dragHint },
  { icon: FolderClosed, title: t.quickstart.features.group, hint: t.quickstart.features.groupHint },
  { icon: BookmarkPlus, title: t.quickstart.features.scene, hint: t.quickstart.features.sceneHint },
  { icon: EyeOff, title: t.quickstart.features.hide, hint: t.quickstart.features.hideHint },
  { icon: MousePointerClick, title: t.quickstart.features.details, hint: t.quickstart.features.detailsHint },
];

/** 每个功能在“完成”一步的状态：已开启为 `on` 和一句说明，没开为 `off`。 */
function featureStatus(key: Feature, s: Settings_Serialize): { on: boolean; text: string } {
  const off = { on: false, text: t.quickstart.summary.off };
  switch (key) {
    case "main": {
      const preset = presetName(s);
      return { on: true, text: preset ? fmt(t.quickstart.summary.preset, { name: preset }) : t.quickstart.summary.custom };
    }
    case "output":
      return s.outputRow === "favorites"
        ? { on: true, text: fmt(t.quickstart.summary.favorites, { count: s.favoriteOutputs.length }) }
        : off;
    case "wheel":
      return s.taskbarWheel ? { on: true, text: t.quickstart.summary.on } : off;
    case "shortcuts": {
      const count = shortcutCount(s);
      return count > 0 ? { on: true, text: fmt(t.quickstart.summary.shortcuts, { count }) } : off;
    }
    case "amp":
      return s.ampEnabled
        ? {
            on: true,
            text:
              s.ampMode === "overall"
                ? t.quickstart.summary.overall
                : fmt(t.quickstart.summary.apps, { count: s.ampApps.length }),
          }
        : off;
    case "reduce":
      return s.reduceEnabled
        ? {
            on: true,
            text:
              s.reduceMode === "overall"
                ? t.quickstart.summary.overall
                : fmt(t.quickstart.summary.apps, { count: s.reduceApps.length }),
          }
        : off;
    case "background":
      return s.backgroundMute
        ? { on: true, text: fmt(t.quickstart.summary.apps, { count: s.backgroundApps.length }) }
        : off;
  }
}

/**
 * “完成”一步：勾选过的功能各一行，写出当前状态（勾了但没开的注明未开启，可在设置中打开）。
 * 不放“打开主窗口”：快速入门在设置窗口中，主窗口一直开在旁边（2026-12-11 用户指出）。
 */
function Summary({ s, chosen }: { s: Settings_Serialize; chosen: Feature[] }) {
  const rows = FEATURES.filter((f) => chosen.includes(f.key));
  return (
    <SettingsGroup label={t.quickstart.summary.title}>
      {rows.length > 0 && (
        <SettingsCard>
          <ul className="flex flex-col gap-2 py-1">
            {rows.map(({ key, icon: Icon, title }) => {
              const { on, text } = featureStatus(key, s);
              return (
                <li key={key} className="flex items-center gap-2.5">
                  <Icon size={16} aria-hidden className={cn("shrink-0", on ? "text-primary" : "text-muted-foreground")} />
                  <span className="min-w-0 flex-1 text-sm">
                    <RichText text={title} />
                  </span>
                  <span className={cn("shrink-0 text-xs", on ? "text-foreground" : "text-muted-foreground")}>
                    {text}
                  </span>
                </li>
              );
            })}
          </ul>
        </SettingsCard>
      )}
    </SettingsGroup>
  );
}

/** 圆形勾选标记：选中时强调色底、白色对勾，未选中时空心圆。 */
function CheckMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4.5 shrink-0 items-center justify-center rounded-full",
        on ? "bg-primary text-primary-foreground" : "border-2 border-muted-foreground/50",
      )}
    >
      {on && <Check size={12} strokeWidth={3} />}
    </span>
  );
}

/** 托盘图标是否在任务栏上，每秒读一次：用户拖动图标后自动打勾。读不到（旧版本 Windows）时不显示状态。 */
function TrayStep() {
  const [promoted, setPromoted] = useState<boolean | null>(null);
  useEffect(() => {
    const check = () => void commands.isTrayIconPromoted().then(setPromoted);
    check();
    const timer = setInterval(check, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="mt-2.5 flex flex-col gap-2.5 px-1">
      <TrayDemo />
      <div className="flex items-center gap-2.5">
        {promoted !== null && (
          <>
            <CheckMark on={promoted} />
            <span role="status">{promoted ? t.quickstart.trayDone : t.quickstart.trayWaiting}</span>
          </>
        )}
        <span className="flex-1" />
        {!promoted && (
          <button
            type="button"
            onClick={() => void commands.openSystemSettings("taskbar")}
            className="relative isolate rounded-md px-1.5 py-0.5 text-xs text-primary hover:bg-accent"
          >
            <Ripple />
            {t.quickstart.trayOpenSettings}
          </button>
        )}
      </div>
    </div>
  );
}

/** 示意动画（index.css 的 `.qs-demo`）：点开任务栏右侧的 ^，把音量图标拖到任务栏上。 */
function TrayDemo() {
  const dim = <span className="size-3.5 rounded-sm bg-current opacity-30" />;
  // 由下往上依次为任务栏、隐藏的图标、鼠标（拖动中的图标跟着鼠标）。各元素的位置写在 index.css 中。
  return (
    <div aria-hidden className="qs-demo relative isolate h-36 overflow-hidden rounded-lg border border-border">
      <div className="absolute inset-x-0 bottom-0 z-0 h-11 bg-card/95 text-xs">
        <span className="qs-demo-chevron absolute flex size-6.5 items-center justify-center rounded-md">
          <ChevronUp size={14} strokeWidth={2.4} />
        </span>
        <span className="qs-demo-slot absolute flex size-5.5 items-center justify-center">
          <Volume2 size={16} />
        </span>
        <Wifi size={16} className="qs-demo-wifi absolute" />
        <span className="qs-demo-clock absolute flex h-11 w-9 items-center justify-end">12:00</span>
      </div>
      <div className="qs-demo-flyout absolute z-10 flex gap-1 rounded-lg bg-popover p-1.5 text-popover-foreground shadow-lg">
        <span className="flex size-6.5 items-center justify-center">{dim}</span>
        <span className="qs-demo-source flex size-6.5 items-center justify-center">
          <Volume2 size={16} />
        </span>
        <span className="flex size-6.5 items-center justify-center">{dim}</span>
      </div>
      {/* 鼠标所在的点（尺寸为 0），拖动中的图标和指针都相对它放置。 */}
      <span className="qs-demo-cursor absolute z-20 size-0">
        <span className="qs-demo-ghost absolute -top-4 -left-4 flex size-6.5 items-center justify-center text-foreground">
          <Volume2 size={16} />
        </span>
        <WinCursor />
      </span>
    </div>
  );
}

/** Windows 11 默认的鼠标指针（白色箭头、黑色描边），箭头尖端对准所在的点。 */
function WinCursor() {
  return (
    <svg width="13" height="20" viewBox="0 0 13 20" className="absolute -top-px -left-px drop-shadow-sm">
      <path
        d="M1 1v15.6l3.9-3.6 2.7 6.1 2.4-1.1-2.7-6h5.2z"
        fill="#fff"
        stroke="#000"
        strokeLinejoin="round"
      />
    </svg>
  );
}
