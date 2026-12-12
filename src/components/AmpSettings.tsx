import { Feather, Zap } from "lucide-react";
import { useState } from "react";
import type { AmpMode, LimiterMode } from "@/bindings";
import { AddAppPicker, AppListRow, useAppCandidates } from "@/components/AppPicker";
import { BoostBar } from "@/components/BoostBar";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RichText } from "@/components/RichText";
import {
  NumberInput,
  NotchSlider,
  Select,
  type SelectOption,
  SettingRow,
  SettingsGroup,
  SubSettings,
  Switch,
} from "@/components/SettingControls";
import { plain } from "@/lib/rich-text";
import { fmt, t } from "@/lib/strings";
import { type AmpKind, ampBoostMax, useSettingsStore } from "@/stores/settings";

const MODES: SelectOption<AmpMode>[] = [
  { value: "apps", label: t.amp.modes.apps },
  { value: "overall", label: t.amp.modes.overall },
];

const LIMITERS: SelectOption<LimiterMode>[] = [
  { value: "lookahead", label: t.amp.limiters.lookahead },
  { value: "soft", label: t.amp.limiters.soft },
  { value: "none", label: t.amp.limiters.none },
];

/** 与后端 `config::AMP_DUCK_RANGE` 一致。 */
const DUCK_RANGE = [1, 30] as const;

/**
 * 本程序不放大也不减小，以 PID 标识的应用重启后标识会变，都不能加入；增幅器也不放大系统声音
 * （音量减小可以）。
 */
const canAdd = (kind: AmpKind, appId: string, own: string | null) =>
  (kind === "reduce" || appId !== "system") && appId !== own && !appId.startsWith("pid:");

/**
 * 设置页“增幅与减小”：增幅器的总开关（打开前确认风险），模式、限幅等；音量减小的开关、模式；
 * 以及两者单应用模式下加入的应用（从正在运行和用过声音的应用中挑，每个一条增幅条 / 减小条）。
 * 规则见 src-tauri/src/audio/boost.rs。`only`：只显示其中一个功能（快速入门里两者各占一步）。
 */
export function AmpSettings({ only }: { only?: AmpKind }) {
  const settings = useSettingsStore((s) => s.settings);
  const defaults = useSettingsStore((s) => s.defaults);
  const save = useSettingsStore((s) => s.save);
  const addAmpApp = useSettingsStore((s) => s.addAmpApp);
  const removeAmpApp = useSettingsStore((s) => s.removeAmpApp);
  const previewAmpLevel = useSettingsStore((s) => s.previewAmpLevel);
  const commitAmpLevel = useSettingsStore((s) => s.commitAmpLevel);
  const [confirming, setConfirming] = useState<"enable" | "extended" | null>(null);
  const known = useAppCandidates();
  if (!settings || !known) return null;
  const s = settings;
  const { own, candidates, runningIds, icons, nameOf } = known;

  type Key = keyof typeof s;
  const isDefault = (key: Key) => !defaults || s[key] === defaults[key];
  const reset = (key: Key) => defaults && void save({ [key]: defaults[key] });
  const max = ampBoostMax(s);
  const boostIds = new Set(s.ampApps.map((a) => a.appId));
  const reduceIds = new Set(s.reduceApps.map((a) => a.appId));

  // 两边不能都是整体：一边选整体时，另一边若是整体改为单应用。
  const setMode = (kind: AmpKind, mode: AmpMode) => {
    const otherOverall = kind === "boost" ? s.reduceMode === "overall" : s.ampMode === "overall";
    const other = mode === "overall" && otherOverall;
    void save(
      kind === "boost"
        ? { ampMode: mode, ...(other && { reduceMode: "apps" as const }) }
        : { reduceMode: mode, ...(other && { ampMode: "apps" as const }) },
    );
  };

  /**
   * 单应用模式下加入的应用：每个一条增幅条 / 减小条，下面是“+ 加入应用”。放在开关的子设置里，
   * 和开关同一张卡片，看得出属于哪个功能。
   */
  const appsRow = (kind: AmpKind) => {
    const boost = kind === "boost";
    const items = boost
      ? s.ampApps.map((a) => ({ appId: a.appId, name: a.name, value: a.boost }))
      : s.reduceApps.map((a) => ({ appId: a.appId, name: a.name, value: a.percent }));
    const mine = boost ? boostIds : reduceIds;
    const other = boost ? reduceIds : boostIds;
    // 已在另一边的也能加入（加入后从那边移出），右侧注明。
    const addable = [...candidates.values()]
      .filter((c) => canAdd(kind, c.appId, own) && !mine.has(c.appId))
      .map((c) =>
        other.has(c.appId) ? { ...c, note: boost ? t.amp.inReduce : t.amp.inBoost } : c,
      );
    return (
      <SettingRow
        title={boost ? t.amp.apps : t.amp.reduceApps}
        below={
          <div className="flex flex-col gap-2">
            {items.length > 0 && (
              <ul className="flex flex-col gap-2">
                {items.map((app) => {
                  const name = nameOf(app.appId) ?? app.name;
                  return (
                    <AppListRow
                      key={app.appId}
                      appId={app.appId}
                      name={name}
                      icon={icons.get(app.appId) ?? null}
                      running={runningIds.has(app.appId)}
                      removeLabel={`${boost ? t.amp.remove : t.amp.reduceRemove}：${name}`}
                      onRemove={() => void removeAmpApp(kind, app.appId)}
                      below={
                        <BoostBar
                          kind={kind}
                          label={fmt(boost ? t.amp.boostLabel : t.amp.reduceLabel, { name })}
                          value={app.value}
                          max={boost ? max : undefined}
                          onChange={(v) => previewAmpLevel(kind, app.appId, v)}
                          onCommit={(v) => void commitAmpLevel(kind, app.appId, v)}
                        />
                      }
                    />
                  );
                })}
              </ul>
            )}
            <AddAppPicker
              candidates={addable}
              onAdd={(app) => void addAmpApp(kind, app)}
              hint={boost ? t.amp.addHint : t.amp.reduceAddHint}
            />
          </div>
        }
      />
    );
  };

  return (
    <>
      {only !== "reduce" && (
        <SettingsGroup>
          <SettingRow
            icon={Zap}
            title={t.amp.enable}
            description={t.amp.enableDescription}
            isDefault={isDefault("ampEnabled")}
            onReset={() => reset("ampEnabled")}
            // 关闭时收起子设置，同输出设备页“显示输出设备”。
            subOpen={s.ampEnabled}
            sub={
              <SubSettings>
                <SettingRow
                  title={t.amp.mode}
                  help={t.amp.modeHelp}
                  isDefault={isDefault("ampMode")}
                  onReset={() => reset("ampMode")}
                >
                  <NotchSlider
                    label={t.amp.mode}
                    value={s.ampMode}
                    options={MODES}
                    onChange={(mode) => setMode("boost", mode)}
                  />
                </SettingRow>
                {s.ampMode === "apps" && appsRow("boost")}
                {s.ampMode === "overall" && (
                  <SettingRow
                    title={t.amp.overallBoost}
                    below={
                      <BoostBar
                        label={t.amp.overallBoost}
                        value={s.ampOverallBoost}
                        max={max}
                        onChange={(v) => previewAmpLevel("boost", null, v)}
                        onCommit={(v) => void commitAmpLevel("boost", null, v)}
                      />
                    }
                  />
                )}
                <SettingRow
                  title={t.amp.allowExtended}
                  help={t.amp.allowExtendedHelp}
                  isDefault={isDefault("ampAllowExtended")}
                  onReset={() => reset("ampAllowExtended")}
                >
                  <Switch
                    label={t.amp.allowExtended}
                    checked={s.ampAllowExtended}
                    onChange={(on) =>
                      on ? setConfirming("extended") : void save({ ampAllowExtended: false })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title={t.amp.limiter}
                  help={t.amp.limiterHelp}
                  isDefault={isDefault("ampLimiter")}
                  onReset={() => reset("ampLimiter")}
                >
                  <Select
                    label={t.amp.limiter}
                    value={s.ampLimiter}
                    options={LIMITERS}
                    onChange={(ampLimiter) => void save({ ampLimiter })}
                  />
                </SettingRow>
                <SettingRow
                  title={t.amp.duck}
                  help={t.amp.duckHelp}
                  isDefault={isDefault("ampDuckPercent")}
                  onReset={() => reset("ampDuckPercent")}
                >
                  <span className="flex items-center gap-1.5">
                    <NumberInput
                      label={t.amp.duck}
                      value={s.ampDuckPercent}
                      min={DUCK_RANGE[0]}
                      max={DUCK_RANGE[1]}
                      step={1}
                      onCommit={(v) => v !== null && void save({ ampDuckPercent: v })}
                    />
                    %
                  </span>
                </SettingRow>
              </SubSettings>
            }
          >
            <Switch
              label={plain(t.amp.enable)}
              checked={s.ampEnabled}
              onChange={(on) => (on ? setConfirming("enable") : void save({ ampEnabled: false }))}
            />
          </SettingRow>
        </SettingsGroup>
      )}
      {only !== "boost" && (
        <SettingsGroup>
          <SettingRow
            icon={Feather}
            title={t.amp.reduceEnable}
            description={t.amp.reduceEnableDescription}
            isDefault={isDefault("reduceEnabled")}
            onReset={() => reset("reduceEnabled")}
            subOpen={s.reduceEnabled}
            sub={
              <SubSettings>
                <SettingRow
                  title={t.amp.mode}
                  help={t.amp.reduceModeHelp}
                  isDefault={isDefault("reduceMode")}
                  onReset={() => reset("reduceMode")}
                >
                  <NotchSlider
                    label={t.amp.mode}
                    value={s.reduceMode}
                    options={MODES}
                    onChange={(mode) => setMode("reduce", mode)}
                  />
                </SettingRow>
                {s.reduceMode === "apps" && appsRow("reduce")}
                {s.reduceMode === "overall" && (
                  <SettingRow
                    title={t.amp.overallReduce}
                    below={
                      <BoostBar
                        kind="reduce"
                        label={t.amp.overallReduce}
                        value={s.reduceOverallPercent}
                        onChange={(v) => previewAmpLevel("reduce", null, v)}
                        onCommit={(v) => void commitAmpLevel("reduce", null, v)}
                      />
                    }
                  />
                )}
              </SubSettings>
            }
          >
            <Switch
              label={t.amp.reduceEnable}
              checked={s.reduceEnabled}
              onChange={(reduceEnabled) => void save({ reduceEnabled })}
            />
          </SettingRow>
        </SettingsGroup>
      )}
      {confirming === "enable" && (
        <ConfirmDialog
          title={t.amp.enableTitle}
          confirmLabel={t.amp.enableConfirm}
          cancelLabel={t.common.cancel}
          onConfirm={() => {
            setConfirming(null);
            void save({ ampEnabled: true });
          }}
          onCancel={() => setConfirming(null)}
        >
          <p className="whitespace-pre-line">
            <RichText text={t.amp.enableBody} />
          </p>
        </ConfirmDialog>
      )}
      {confirming === "extended" && (
        <ConfirmDialog
          title={t.amp.allowExtendedTitle}
          confirmLabel={t.amp.allowExtendedConfirm}
          cancelLabel={t.common.cancel}
          onConfirm={() => {
            setConfirming(null);
            void save({ ampAllowExtended: true });
          }}
          onCancel={() => setConfirming(null)}
        >
          <p>
            <RichText text={t.amp.allowExtendedBody} />
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
