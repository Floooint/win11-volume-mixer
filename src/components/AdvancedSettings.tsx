import {
  Cpu,
  Hourglass,
  LayoutGrid,
  Leaf,
  MemoryStick,
  Sparkles,
  Speaker,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  commands,
  type WindowPolicy_Serialize as WindowPolicy,
  type VirtualAudio,
} from "@/bindings";
import { RichText } from "@/components/RichText";
import { presets, useSettingKeys } from "@/components/SharedSettings";
import {
  NumberInput,
  PresetSlider,
  Select,
  type SelectOption,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { cn } from "@/lib/utils";
import { t } from "@/lib/strings";

/** `name`：标题下方说明里用的短名，不带“（推荐）”，免得“）：”连在一起挤成两行。 */
const MODES: (SelectOption<WindowPolicy> & { hint: string; name?: string })[] = [
  {
    value: "smart",
    label: t.settings.modes.smart,
    name: t.settings.modes.smartName,
    hint: t.settings.modes.smartHint,
    icon: Sparkles,
  },
  { value: "resident", label: t.settings.modes.resident, hint: t.settings.modes.residentHint, icon: Zap },
  { value: "silent", label: t.settings.modes.silent, hint: t.settings.modes.silentHint, icon: Leaf },
];

/** 运行模式的说明，直接显示在标题下方：每种模式一行，当前模式加深。 */
function ModesDescription({ current }: { current: WindowPolicy }) {
  return (
    <>
      {MODES.map((mode) => (
        <span
          key={mode.value}
          className={cn("block", mode.value === current && "text-foreground")}
        >
          <span className="font-medium">{mode.name ?? mode.label}</span>：<RichText text={mode.hint} />
        </span>
      ))}
    </>
  );
}

/** 与后端 `SMART_SECONDS_RANGE` 保持一致。 */
const MIN_SECONDS = 10;
const MAX_SECONDS = 600;
const SECONDS_PRESETS = presets([10, 30, 60, 120, 300, 600]);

/** 托盘区停留多久后预加载（毫秒），与后端 `PREWARM_DELAY_RANGE` 保持一致。 */
const MAX_PREWARM_DELAY = 1000;

/** 与后端 `LOAD_TIMEOUT_RANGE` 保持一致。 */
const MIN_LOAD_TIMEOUT = 1;
const MAX_LOAD_TIMEOUT = 30;

/**
 * “高级 › 调试”：添加虚拟的发声应用和输出设备，查看应用或设备很多时的界面（见
 * src-tauri/src/debug_virtual.rs）。数量只保存在后端内存中，重启后清零。
 */
function DebugSettings({ children }: { children?: ReactNode }) {
  const [counts, setCounts] = useState<VirtualAudio | null>(null);
  useEffect(() => {
    void commands.getVirtualAudio().then(setCounts);
  }, []);
  if (!counts) return null;
  const set = (patch: Partial<VirtualAudio>) => {
    const next = { ...counts, ...patch };
    setCounts(next);
    void commands.setVirtualAudio(next.apps, next.outputs);
  };
  return (
    <SettingsGroup label={t.settings.groups.debug}>
      {children}
      <SettingRow
        icon={LayoutGrid}
        title={t.settings.virtualApps}
        description={t.settings.virtualHelp}
        isDefault={counts.apps === 0}
        onReset={() => set({ apps: 0 })}
      >
        <NumberInput
          label={t.settings.virtualApps}
          value={counts.apps}
          min={0}
          max={counts.max}
          step={1}
          onCommit={(apps) => apps !== null && set({ apps })}
        />
      </SettingRow>
      <SettingRow
        icon={Speaker}
        title={t.settings.virtualOutputs}
        isDefault={counts.outputs === 0}
        onReset={() => set({ outputs: 0 })}
      >
        <NumberInput
          label={t.settings.virtualOutputs}
          value={counts.outputs}
          min={0}
          max={counts.max}
          step={1}
          onCommit={(outputs) => outputs !== null && set({ outputs })}
        />
      </SettingRow>
    </SettingsGroup>
  );
}

/**
 * 设置“高级”页：性能（运行模式、硬件加速）和调试。
 * `restartNeeded`：本次在设置页改过“硬件加速”，提示需要重启；`onRestartNeeded`：改了这一项时调用。
 */
export function AdvancedSettings({
  restartNeeded,
  onRestartNeeded,
}: {
  restartNeeded: boolean;
  onRestartNeeded: () => void;
}) {
  const { s, save, isDefault, reset } = useSettingKeys();
  if (!s) return null;
  return (
    <>
      <SettingsGroup label={t.settings.groups.performance}>
        <SettingRow
          icon={MemoryStick}
          title={t.settings.windowPolicy}
          description={<ModesDescription current={s.windowPolicy} />}
          isDefault={isDefault("windowPolicy")}
          onReset={() => reset("windowPolicy")}
          sub={
            s.windowPolicy !== "resident" && (
              <SubSettings>
                {s.windowPolicy === "smart" && (
                  <SettingRow
                    title={t.settings.releaseSeconds}
                    help={t.settings.releaseSecondsHelp}
                    isDefault={isDefault("smartReleaseSeconds")}
                    onReset={() => reset("smartReleaseSeconds")}
                    below={
                      <PresetSlider
                        label={t.settings.releaseSecondsLabel}
                        value={s.smartReleaseSeconds}
                        presets={SECONDS_PRESETS}
                        onChange={(seconds) =>
                          seconds !== null && save({ smartReleaseSeconds: seconds })
                        }
                      />
                    }
                  >
                    <span className="flex items-center gap-1.5">
                      <NumberInput
                        label={t.settings.releaseSecondsLabel}
                        value={s.smartReleaseSeconds}
                        min={MIN_SECONDS}
                        max={MAX_SECONDS}
                        step={10}
                        onCommit={(seconds) =>
                          seconds !== null && save({ smartReleaseSeconds: seconds })
                        }
                      />
                      {t.common.seconds}
                    </span>
                  </SettingRow>
                )}
                <SettingRow
                  title={t.settings.prewarm}
                  description={t.settings.prewarmDescription}
                  isDefault={isDefault("prewarmOnHover")}
                  onReset={() => reset("prewarmOnHover")}
                >
                  <Switch
                    label={t.settings.prewarm}
                    checked={s.prewarmOnHover}
                    onChange={(prewarmOnHover) => save({ prewarmOnHover })}
                  />
                </SettingRow>
                {s.prewarmOnHover && (
                  <SettingRow
                    title={t.settings.prewarmDelay}
                    help={t.settings.prewarmDelayHelp}
                    isDefault={isDefault("prewarmDelayMs")}
                    onReset={() => reset("prewarmDelayMs")}
                  >
                    <span className="flex items-center gap-1.5">
                      <NumberInput
                        label={t.settings.prewarmDelayLabel}
                        value={s.prewarmDelayMs}
                        min={0}
                        max={MAX_PREWARM_DELAY}
                        step={100}
                        onCommit={(ms) => ms !== null && save({ prewarmDelayMs: ms })}
                      />
                      {t.common.milliseconds}
                    </span>
                  </SettingRow>
                )}
              </SubSettings>
            )
          }
        >
          <Select
            label={t.settings.windowPolicy}
            value={s.windowPolicy}
            options={MODES}
            onChange={(windowPolicy) => save({ windowPolicy })}
          />
        </SettingRow>
        <SettingRow
          icon={Cpu}
          title={t.settings.hardwareAcceleration}
          help={t.settings.hardwareAccelerationHelp}
          isDefault={isDefault("hardwareAcceleration")}
          onReset={() => {
            onRestartNeeded();
            reset("hardwareAcceleration");
          }}
        >
          {restartNeeded && <span className="text-xs text-muted-foreground">{t.settings.restartNeeded}</span>}
          <Switch
            label={t.settings.hardwareAcceleration}
            checked={s.hardwareAcceleration}
            onChange={(hardwareAcceleration) => {
              onRestartNeeded();
              save({ hardwareAcceleration });
            }}
          />
        </SettingRow>
      </SettingsGroup>
      <DebugSettings>
        <SettingRow
          icon={Hourglass}
          title={t.settings.loadTimeout}
          help={t.settings.loadTimeoutHelp}
          isDefault={isDefault("loadTimeoutSeconds")}
          onReset={() => reset("loadTimeoutSeconds")}
        >
          <span className="flex items-center gap-1.5">
            <NumberInput
              label={t.settings.loadTimeoutLabel}
              value={s.loadTimeoutSeconds}
              min={MIN_LOAD_TIMEOUT}
              max={MAX_LOAD_TIMEOUT}
              step={1}
              onCommit={(seconds) => seconds !== null && save({ loadTimeoutSeconds: seconds })}
            />
            {t.common.seconds}
          </span>
        </SettingRow>
      </DebugSettings>
    </>
  );
}
