import { type ReactNode, type RefObject, useRef, useState } from "react";
import type { VolumeState } from "@/bindings";
import { AudioLines } from "@/components/animate-ui/icons/audio-lines";
import { IconButton } from "@/components/IconButton";
import { RollingNumber } from "@/components/RollingNumber";
import { Tooltip } from "@/components/Tooltip";
import { VolumeIcon } from "@/components/VolumeIcon";
import { VolumeSlider } from "@/components/VolumeSlider";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";
import { useSettingsStore } from "@/stores/settings";

type VolumeRowProps = {
  name: string;
  /** 名称下方的补充说明，如设备名或“2 个会话”。 */
  detail?: ReactNode;
  volume: VolumeState;
  onVolumeChange: (volume: number) => void;
  onMuteChange: (muted: boolean) => void;
  /** 一次音量调节结束时调用（松开拖动、滚轮停止、输入音量），参数为最终音量。 */
  onVolumeCommit?: (volume: number) => void;
  /** 是否正在发声：高亮显示并出现“播放中”动画。`undefined` 表示不区分（如系统音量）。 */
  active?: boolean;
  /** 左侧的应用图标或占位字母。 */
  leading?: ReactNode;
  /** 名称右侧的额外内容，如置顶标记。 */
  trailing?: ReactNode;
  /** 所在的滚动列表，见 `VolumeSlider` 的同名参数。 */
  scrollAreaRef?: RefObject<HTMLElement | null>;
  /** 音量数字放在滑块后面（名称右侧留给 `trailing`，如紧凑样式的设备图标）。 */
  valueAfterSlider?: boolean;
  /** 音量数字一直显示（总音量），否则只在悬停或焦点在行内时显示。 */
  valueAlwaysVisible?: boolean;
  className?: string;
  /** 焦点在这一行的滑块上时按 Enter（应用行开关详情、分组展开 / 折叠），参数为这一行的根元素。 */
  onEnter?: (row: HTMLElement) => void;
};

/**
 * 音量数字：平时隐藏（`alwaysVisible` 时一直显示），鼠标悬停在这一行（或键盘焦点在行内）时显示；
 * 点击后变为输入框，回车或失焦确认，Esc 取消，↑ / ↓ 每次调 1。
 * 静音时显示“静音”（始终可见），点击同样可输入音量。
 */
function VolumeValue({
  name,
  volume,
  alwaysVisible,
  onChange,
  onCommit,
}: {
  name: string;
  volume: VolumeState;
  alwaysVisible: boolean;
  onChange: (volume: number) => void;
  onCommit?: (volume: number) => void;
}) {
  const percent = Math.round(volume.volume * 100);
  const [draft, setDraft] = useState<string | null>(null);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);

  const finish = () => {
    const value = Number.parseInt(draft ?? "", 10);
    setDraft(null);
    if (cancelled.current || Number.isNaN(value)) return;
    const volume = Math.min(100, Math.max(0, value)) / 100;
    onChange(volume);
    onCommit?.(volume);
  };

  if (draft !== null) {
    return (
      <input
        autoFocus
        aria-label={fmt(t.volume.inputLabel, { name })}
        inputMode="numeric"
        maxLength={3}
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelled.current = true;
            e.currentTarget.blur();
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const current = Number.parseInt(draft, 10) || 0;
            const next = current + (e.key === "ArrowUp" ? 1 : -1);
            setDraft(String(Math.min(100, Math.max(0, next))));
          }
        }}
        className={cn(
          "h-5 w-10 rounded-sm border border-primary/60 bg-background px-1 text-right text-xs tabular-nums",
          "text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring",
        )}
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={
        volume.muted ? fmt(t.volume.mutedLabel, { name }) : fmt(t.volume.volumeLabel, { name, percent })
      }
      onClick={() => {
        cancelled.current = false;
        setDraft(String(percent));
      }}
      className={cn(
        // 不换行、不被压缩：放在滑块后面时（紧凑图标样式），“静音”会被挤成竖排两行。
        "shrink-0 rounded-sm px-1 text-xs whitespace-nowrap tabular-nums text-muted-foreground transition-opacity",
        "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        // 静音提示始终可见；数字只在悬停或键盘焦点在行内时显示（仍占位，显示时不跳动）。
        // 用 focus-visible：鼠标拖完滑块后焦点留在拖柄上，鼠标移出后不应继续显示。
        !volume.muted &&
          !alwaysVisible &&
          "opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100",
      )}
    >
      {volume.muted ? (
        t.common.mute
      ) : (
        <>
          <RollingNumber value={percent} />%
        </>
      )}
    </button>
  );
}

/**
 * 一行音量控制：名称、静音按钮、滑块、百分比。系统音量和应用音量共用。
 * 鼠标在整行任意位置滚动滚轮即可调节音量（所在列表可滚动时除外）。
 */
export function VolumeRow({
  name,
  detail,
  volume,
  onVolumeChange,
  onMuteChange,
  onVolumeCommit,
  active,
  leading,
  trailing,
  scrollAreaRef,
  valueAfterSlider = false,
  valueAlwaysVisible = false,
  className,
  onEnter,
}: VolumeRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const inactive = active === false;
  const unmute = useSettingsStore((s) => s.settings?.unmuteOnVolumeChange ?? true);
  // 静音时调到大于 0 先取消静音，否则拖上去仍然没有声音。取消后 `volume.muted` 随乐观更新变为 false，拖动中只触发一次。
  const changeVolume = (next: number) => {
    if (unmute && volume.muted && next > 0) onMuteChange(false);
    onVolumeChange(next);
  };
  const value = (
    <VolumeValue
      name={name}
      volume={volume}
      alwaysVisible={valueAlwaysVisible}
      onChange={changeVolume}
      onCommit={onVolumeCommit}
    />
  );

  return (
    <div
      ref={rowRef}
      // ↑ / ↓ 在各音量行的滑块之间移动焦点，见 src/lib/keyboard-nav.ts。
      data-nav="volume"
      onKeyDown={(e) => {
        const onSlider = (e.target as Element).matches("[role=slider]");
        if (!onEnter || e.key !== "Enter" || e.repeat || !onSlider) return;
        e.preventDefault();
        onEnter(e.currentTarget);
      }}
      className={cn("group/row flex items-center gap-3", className)}
    >
      {leading && (
        <div className={cn("transition-opacity", inactive && "opacity-60")}>{leading}</div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {active && !volume.muted && (
              <AudioLines
                size={14}
                animate
                loop
                aria-label={t.common.playing}
                className="shrink-0 text-primary"
              />
            )}
            {/* 名称被截断时悬停显示全名。 */}
            <Tooltip content={name} onlyWhenTruncated>
              <p
                className={cn(
                  "truncate text-sm transition-colors",
                  active ? "font-semibold text-foreground" : "font-medium",
                  inactive && "text-muted-foreground",
                )}
              >
                {name}
              </p>
            </Tooltip>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!valueAfterSlider && value}
            {trailing}
          </div>
        </div>
        {detail &&
          (typeof detail === "string" ? (
            <p className="truncate text-xs text-muted-foreground">{detail}</p>
          ) : (
            detail
          ))}
        {/* 静音按钮和滑块一行用于调节音量：点在这里（包括轨道、按钮之间的空隙）不切换应用详情。 */}
        <div
          data-no-details
          className={cn(
            "mt-row-inner flex items-center gap-1 transition-opacity",
            inactive && "opacity-60",
          )}
        >
          <IconButton
            label={fmt(volume.muted ? t.volume.unmuteApp : t.volume.muteApp, { name })}
            onClick={() => onMuteChange(!volume.muted)}
            className="-ml-1.5 size-7"
          >
            <VolumeIcon volume={volume.volume} muted={volume.muted} />
          </IconButton>
          <VolumeSlider
            label={fmt(t.volume.sliderLabel, { name })}
            value={volume.volume}
            muted={volume.muted}
            onChange={changeVolume}
            onCommit={onVolumeCommit}
            wheelAreaRef={rowRef}
            scrollAreaRef={scrollAreaRef}
          />
          {valueAfterSlider && value}
        </div>
      </div>
    </div>
  );
}
