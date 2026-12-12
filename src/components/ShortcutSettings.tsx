import {
  AppWindow,
  ArrowRight,
  type LucideIcon,
  MicOff,
  Mouse,
  MousePointerClick,
  Settings as SettingsIcon,
  Speaker,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type Settings, type ShortcutAction, type ShortcutError } from "@/bindings";
import { Ripple } from "@/components/Ripple";
import { SettingRow, ShortcutInput } from "@/components/SettingControls";
import { Tooltip } from "@/components/Tooltip";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";
import { plain } from "@/lib/rich-text";
import { fmt, t } from "@/lib/strings";

type ShortcutKey =
  | "shortcutToggleWindow"
  | "shortcutOpenSettings"
  | "shortcutNextOutput"
  | "shortcutVolumeUp"
  | "shortcutVolumeDown"
  | "shortcutToggleMute"
  | "shortcutToggleMic";

const SHORTCUTS: { key: ShortcutKey; action: ShortcutAction; title: string; icon: LucideIcon; help?: string }[] = [
  {
    key: "shortcutToggleWindow",
    action: "toggleWindow",
    title: t.settings.toggleWindow,
    icon: AppWindow,
  },
  {
    key: "shortcutOpenSettings",
    action: "openSettings",
    title: t.settings.openSettings,
    icon: SettingsIcon,
  },
  {
    key: "shortcutNextOutput",
    action: "nextOutput",
    title: t.common.nextFavoriteOutput,
    icon: Speaker,
  },
  {
    key: "shortcutVolumeUp",
    action: "volumeUp",
    title: t.settings.volumeUp,
    icon: Volume2,
    help: t.settings.volumeShortcutHelp,
  },
  {
    key: "shortcutVolumeDown",
    action: "volumeDown",
    title: t.settings.volumeDown,
    icon: Volume1,
    help: t.settings.volumeShortcutHelp,
  },
  {
    key: "shortcutToggleMute",
    action: "toggleMute",
    title: t.settings.toggleMute,
    icon: VolumeX,
  },
  {
    key: "shortcutToggleMic",
    action: "toggleMic",
    title: t.settings.toggleMic,
    icon: MicOff,
  },
];

/** 设了几个全局快捷键（快速入门据此默认勾选“快捷键”，并在“完成”一步汇总）。 */
export const shortcutCount = (s: Settings) => SHORTCUTS.filter(({ key }) => s[key] !== null).length;

/**
 * 全局快捷键：各项分别设置，默认都不设置。注册失败（被占用）的显示原因。
 * `hideNextOutput`：不显示“切换到下一个常用设备”（快速入门中还没设置常用设备，这一项用不了）。
 * “切换到下一个常用设备”下方一直有跳到输出设备页的链接；没开常用设备时，右侧换成“开启”按钮。
 */
export function ShortcutSettings({
  hideNextOutput = false,
  onOpenOutputs,
}: {
  hideNextOutput?: boolean;
  onOpenOutputs?: () => void;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);
  const [errors, setErrors] = useState<ShortcutError[]>([]);
  const refreshErrors = () => void commands.getShortcutErrors().then(setErrors);
  useEffect(refreshErrors, []);

  if (!settings) return null;
  const favoritesOn = settings.outputRow === "favorites";
  const quickSwitch = favoritesOn && settings.favoriteOutputs.length > 0;
  const shown = SHORTCUTS.filter(({ action }) => !(hideNextOutput && action === "nextOutput"));
  const outputsLink = (text: string) =>
    onOpenOutputs ? (
      <button
        type="button"
        onClick={onOpenOutputs}
        data-nav-skip
        className={cn(
          "relative isolate -mx-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs text-primary",
          "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        <Ripple />
        {text}
        <ArrowRight size={11} aria-hidden className="shrink-0" />
      </button>
    ) : (
      text
    );

  return (
    <>
      {shown.map(({ key, action, title, icon, help }) => {
        const error = errors.find((e) => e.action === action)?.message;
        if (action === "nextOutput" && !quickSwitch) {
          return (
            <SettingRow
              key={key}
              icon={icon}
              title={title}
              help={help}
              description={outputsLink(
                favoritesOn ? t.settings.nextFavoriteOutputNoFavorites : t.settings.nextFavoriteOutputSettings,
              )}
            >
              {!favoritesOn && (
                <Tooltip content={t.settings.nextFavoriteOutputEnableTip}>
                  <button
                    type="button"
                    onClick={() => void save({ outputRow: "favorites" })}
                    className={cn(
                      "relative isolate inline-flex h-8 min-w-28 items-center justify-center rounded-md px-2 text-xs font-medium",
                      "bg-primary text-primary-foreground hover:bg-primary/90",
                      "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    )}
                  >
                    <Ripple />
                    {t.settings.nextFavoriteOutputEnable}
                  </button>
                </Tooltip>
              )}
            </SettingRow>
          );
        }
        return (
          <SettingRow
            key={key}
            icon={icon}
            title={title}
            help={help}
            isDefault={settings[key] === null}
            onReset={() => void save({ [key]: null }).then(() => setTimeout(refreshErrors, 100))}
            resetAsClear
            description={action === "nextOutput" ? outputsLink(t.settings.nextFavoriteOutputSettings) : undefined}
            below={error && <p className="text-xs text-destructive">{error}</p>}
          >
            <ShortcutInput
              label={plain(title)}
              value={settings[key]}
              onChange={(shortcut) => {
                const used = SHORTCUTS.find(
                  (other) => other.key !== key && shortcut !== null && settings[other.key] === shortcut,
                );
                if (used) return fmt(t.settings.shortcutUsed, { title: plain(used.title) });
                // 保存后后端重新注册，再读取结果（录入结束时恢复快捷键也会重新注册，稍后再读一次）。
                void save({ [key]: shortcut }).then(() => setTimeout(refreshErrors, 100));
                return null;
              }}
            />
          </SettingRow>
        );
      })}
    </>
  );
}

type WheelKeysKey = "wheelModifierMaster" | "wheelModifierApp";

const WHEEL_KEYS: { key: WheelKeysKey; title: string; icon: LucideIcon; help: string }[] = [
  {
    key: "wheelModifierMaster",
    title: t.settings.wheelModifierMaster,
    icon: Mouse,
    help: t.settings.wheelModifierMasterHelp,
  },
  {
    key: "wheelModifierApp",
    title: t.settings.wheelModifierApp,
    icon: MousePointerClick,
    help: t.settings.wheelModifierAppHelp,
  },
];

/** 与后端 `tray/wheel_block.rs` 的 `MAX_KEYS` 一致。 */
const MAX_WHEEL_KEYS = 4;

/** `KeyboardEvent.code` 对应的键名，与后端 `tray/wheel_block.rs` 的 `key_code` 一致。区分左右。 */
function wheelKeyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const numpad = /^Numpad(\d)$/.exec(code);
  if (numpad) return `Num${numpad[1]}`;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  const named: Record<string, string> = {
    ControlLeft: "LCtrl",
    ControlRight: "RCtrl",
    ShiftLeft: "LShift",
    ShiftRight: "RShift",
    AltLeft: "LAlt",
    AltRight: "RAlt",
    MetaLeft: "LWin",
    MetaRight: "RWin",
    CapsLock: "CapsLock",
    Tab: "Tab",
    Space: "Space",
    ContextMenu: "Menu",
    ScrollLock: "ScrollLock",
    Pause: "Pause",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    PageUp: "PageUp",
    PageDown: "PageDown",
    Home: "Home",
    End: "End",
    Insert: "Insert",
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    NumpadAdd: "NumAdd",
    NumpadSubtract: "NumSub",
    NumpadMultiply: "NumMul",
    NumpadDivide: "NumDiv",
    NumpadDecimal: "NumDot",
  };
  return named[code] ?? null;
}

/** 鼠标按键（`MouseEvent.button`）对应的键名：中键和两个侧键。左右键不能用。 */
const MOUSE_KEYS: Record<number, string> = { 1: "Mouse3", 3: "Mouse4", 4: "Mouse5" };

/** 键名在界面上的写法：左 Ctrl、右 Shift、鼠标侧键 1 等，其余原样显示。 */
function wheelKeyLabel(name: string): string {
  const side = /^([LR])(Ctrl|Shift|Alt|Win)$/.exec(name);
  if (side) return fmt(side[1] === "L" ? t.settings.keyLeft : t.settings.keyRight, { key: side[2] });
  return (t.settings.keyNames as Record<string, string>)[name] ?? name;
}

const sameKeys = (a: string | null, b: string | null) =>
  !!a && !!b && [...a.split("+")].sort().join("+") === [...b.split("+")].sort().join("+");

/**
 * 录入一组键：点击后按住要用的键（可以是一个或几个，也可以是鼠标中键、侧键），松开任意一个时确认。
 * 单独按 Esc 取消，单独按 Backspace / Delete 清除。录入期间暂停全局快捷键。
 */
function WheelKeysInput({
  value,
  label,
  onChange,
}: {
  value: string | null;
  label: string;
  /** 录入完成，`null` 为清除。返回错误时显示在下方并继续录入。 */
  onChange: (keys: string | null) => string | null;
}) {
  const [recording, setRecording] = useState(false);
  /** 录入中正按着的键，按按下的顺序。 */
  const [held, setHeld] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    void commands.pauseShortcuts(true);
    return () => void commands.pauseShortcuts(false);
  }, [recording]);

  const stop = () => {
    setRecording(false);
    setHeld([]);
    setHint(null);
  };
  const press = (name: string | null) => {
    if (!name) return setHint(t.controls.shortcutUnsupported);
    setHint(null);
    setHeld((keys) => (keys.includes(name) || keys.length >= MAX_WHEEL_KEYS ? keys : [...keys, name]));
  };
  /** 松开任意一个键：按当前按着的这组键确认。 */
  const release = () => {
    if (held.length === 0) return;
    const error = onChange(held.join("+"));
    if (error) {
      setHeld([]);
      return setHint(error);
    }
    stop();
  };

  const shown = recording ? held : (value?.split("+") ?? []);
  return (
    <span className="flex flex-col items-end">
      <button
        type="button"
        aria-label={fmt(t.controls.shortcutLabel, {
          label,
          value: value ? value.split("+").map(wheelKeyLabel).join(" + ") : t.common.notSet,
          state: recording ? t.controls.shortcutRecording : t.controls.shortcutClickToChange,
        })}
        onClick={() => (recording ? stop() : setRecording(true))}
        // 录入时方向键是要录的键，不移动焦点（见 src/lib/keyboard-nav.ts）。
        data-recording={recording || undefined}
        onKeyDown={(e) => {
          if (!recording) return;
          // Tab：取消录入，放行焦点移动（失焦时 onBlur 结束录入），不记成按键。
          if (e.key === "Tab") return;
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (held.length === 0 && e.key === "Escape") return stop();
          if (held.length === 0 && (e.key === "Backspace" || e.key === "Delete")) {
            onChange(null);
            return stop();
          }
          press(wheelKeyName(e.code));
        }}
        onKeyUp={(e) => {
          if (!recording) return;
          e.preventDefault();
          release();
        }}
        onMouseDown={(e) => {
          if (!recording || e.button === 0 || e.button === 2) return;
          e.preventDefault();
          press(MOUSE_KEYS[e.button] ?? null);
        }}
        onMouseUp={(e) => {
          if (!recording || e.button === 0 || e.button === 2) return;
          // 侧键松开时浏览器会后退 / 前进。
          e.preventDefault();
          release();
        }}
        onAuxClick={(e) => e.preventDefault()}
        onBlur={stop}
        className={cn(
          "relative isolate inline-flex h-8 min-w-28 items-center justify-center gap-1 rounded-md border px-2 whitespace-nowrap",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          recording
            ? "border-primary bg-primary/10 text-primary"
            : "border-input bg-background hover:bg-accent/60",
        )}
      >
        <Ripple />
        {shown.length > 0 ? (
          shown.map((name) => (
            <kbd
              key={name}
              className="rounded border border-border bg-muted px-1 font-sans text-11 leading-4 text-foreground"
            >
              {wheelKeyLabel(name)}
            </kbd>
          ))
        ) : (
          <span className={cn("text-xs", !recording && "text-muted-foreground")}>
            {recording ? t.controls.wheelKeysPress : t.common.notSet}
          </span>
        )}
      </button>
      {recording && (
        <span className="mt-0.5 text-11 text-muted-foreground">{hint ?? t.controls.shortcutKeys}</span>
      )}
    </span>
  );
}

/**
 * 按住键 + 滚轮：按住设置的那组键滚动滚轮，在任何位置调总音量 / 前台应用的音量。两项分别录入，
 * 不设置即关闭（默认）。两项不能相同。`only`：只显示其中一项（“常规 › 滚轮和快捷键”引用调总音量的一项）。
 */
export function WheelModifierSettings({ only }: { only?: WheelKeysKey } = {}) {
  const settings = useSettingsStore((s) => s.settings);
  const save = useSettingsStore((s) => s.save);

  if (!settings) return null;

  return (
    <>
      {WHEEL_KEYS.filter(({ key }) => !only || key === only).map(({ key, title, icon, help }) => {
        const other = WHEEL_KEYS.find((m) => m.key !== key)!;
        return (
          <SettingRow
            key={key}
            icon={icon}
            title={title}
            help={help}
            isDefault={settings[key] === null}
            onReset={() => void save({ [key]: null })}
            resetAsClear
          >
            <WheelKeysInput
              label={title}
              value={settings[key]}
              onChange={(keys) => {
                if (sameKeys(keys, settings[other.key])) {
                  return fmt(t.settings.shortcutUsed, { title: other.title });
                }
                void save({ [key]: keys });
                return null;
              }}
            />
          </SettingRow>
        );
      })}
    </>
  );
}
