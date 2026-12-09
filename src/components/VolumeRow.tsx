import { type ReactNode, type RefObject, useRef, useState } from "react";
import type { VolumeState } from "@/bindings";
import { PlayingIcon } from "@/components/PlayingIcon";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { RollingNumber } from "@/components/RollingNumber";
import { VolumeIcon } from "@/components/VolumeIcon";
import { VolumeSlider } from "@/components/VolumeSlider";
import { isEntered, isTextInput, returnToCard } from "@/lib/keyboard-nav";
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
  /**
   * 焦点在这一行的滑块上时按 Enter（应用行开关详情并进入这一行、分组展开 / 折叠、总音量打开设备列表），
   * 参数为这一行的根元素。不传时 Enter 进入这一行（见 src/lib/keyboard-nav.ts）。
   */
  onEnter?: (row: HTMLElement) => void;
  /** 进入这一行后按 Esc 退回时调用，如关闭应用详情。 */
  onLeave?: () => void;
  /** 音量条下方的内容，如增幅条。 */
  below?: ReactNode;
  /** 名称后面的浅色文字，如分组的“（2 个应用）”。 */
  nameSuffix?: ReactNode;
  /** 悬停名称时一直显示的提示（默认只在名称放不下时显示全名）。 */
  nameTitle?: string;
  /**
   * 不显示名称行（设置“显示应用名称”关闭）：`detail` 也不显示，`trailing` 放到滑块后面；
   * 音量数字改为拖柄上方的气泡（见 `ValueBubble`），音量条伸到最右端。
   */
  hideName?: boolean;
};

/**
 * 音量数字：平时隐藏（`alwaysVisible` 时一直显示），鼠标悬停在这一行（或键盘焦点在行内）时显示；
 * 点击后变为输入框，回车或失焦确认，Esc 取消，↑ / ↓ 每次调 1。
 * 静音时显示“静音”（始终可见），点击同样可输入音量。
 * 宽度固定为“100%”和“静音”中较宽的一个，位数变化、静音、点开输入框时旁边的音量条不跟着变长变短。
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

  const field =
    draft !== null ? (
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
          // 结束输入后焦点回到这一行的音量滑块（见 src/lib/keyboard-nav.ts），失焦时保存或取消。
          if (e.key === "Enter") returnToCard(e.currentTarget);
          if (e.key === "Escape") {
            cancelled.current = true;
            returnToCard(e.currentTarget);
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const current = Number.parseInt(draft, 10) || 0;
            const next = current + (e.key === "ArrowUp" ? 1 : -1);
            setDraft(String(Math.min(100, Math.max(0, next))));
          }
        }}
        className={cn(
          // 叠在格子上、不参与撑宽（输入框自带的默认宽度会把格子撑大），高度比文字略高，上下居中。
          "absolute inset-x-0 top-1/2 h-5 -translate-y-1/2 rounded-sm border border-primary/60 bg-background px-1 text-right",
          "text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring",
        )}
      />
    ) : (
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
          "col-start-1 row-start-1 rounded-sm px-1 text-right text-muted-foreground transition-opacity",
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
  return (
    // 不换行、不被压缩：放在滑块后面时（紧凑图标样式），“静音”会被挤成竖排两行。
    // 看不见的“100%”“静音”叠在同一格里撑出宽度，字号变了也准。
    <span className="relative grid shrink-0 text-xs whitespace-nowrap tabular-nums">
      {["100%", t.common.mute].map((text) => (
        <span key={text} aria-hidden className="invisible col-start-1 row-start-1 px-1">
          {text}
        </span>
      ))}
      {field}
    </span>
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
  onLeave,
  below,
  nameSuffix,
  nameTitle,
  hideName = false,
}: VolumeRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const percent = Math.round(volume.volume * 100);
  const inactive = active === false;
  const unmute = useSettingsStore((s) => s.settings?.unmuteOnVolumeChange ?? true);
  const showPlayingIcon = useSettingsStore((s) => s.settings?.showPlayingIcon ?? true);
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
      // ↑ / ↓ / Tab 在各音量行的滑块之间移动焦点，见 src/lib/keyboard-nav.ts。
      data-nav="volume"
      onKeyDown={(e) => {
        const row = e.currentTarget;
        const target = e.target as Element;
        // 只算这一行的音量滑块，不算增幅条和嵌在里面的其他行。
        const onSlider =
          target.matches("[data-volume-slider] [role=slider]") && target.closest("[data-nav]") === row;
        if (e.repeat || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
        if (e.key === " " && onSlider) {
          e.preventDefault();
          onMuteChange(!volume.muted);
        } else if (e.key === "Escape" && onLeave && isEntered(row) && !isTextInput(target)) {
          // 不阻止：退回这一行由 keyboard-nav 接着处理。
          onLeave();
        } else if (e.key === "Enter" && onEnter && onSlider) {
          e.preventDefault();
          onEnter(row);
        }
      }}
      // 数字气泡什么时候显示，见 src/index.css 的 [data-value-bubble]。
      data-volume-row
      className={cn("group/row flex items-center gap-3", className)}
    >
      {leading && (
        <div className={cn("transition-opacity", inactive && "opacity-60")}>{leading}</div>
      )}
      <div className="min-w-0 flex-1">
        {!hideName && (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {active && !volume.muted && showPlayingIcon && (
                <PlayingIcon
                  size={14}
                  aria-label={t.common.playing}
                  className="shrink-0 text-primary"
                />
              )}
              <OverflowText
                title={nameTitle}
                onlyWhenTruncated={!nameTitle}
                className={cn(
                  "text-sm transition-colors",
                  active ? "font-semibold text-foreground" : "font-medium",
                  inactive && "text-muted-foreground",
                )}
              >
                {name}
              </OverflowText>
              {nameSuffix && (
                // 全角括号自带留白，抵掉外层的间距，紧跟在名称后面。
                // 与音量数字一样只在悬停或键盘焦点在行内时显示（仍占位，显示时不跳动）。
                <span
                  className={cn(
                    "-ml-1.5 shrink-0 text-sm whitespace-nowrap text-muted-foreground transition-opacity",
                    "opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100",
                  )}
                >
                  {nameSuffix}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!valueAfterSlider && value}
              {trailing}
            </div>
          </div>
        )}
        {!hideName &&
          detail &&
          (typeof detail === "string" ? (
            <OverflowText className="text-xs text-muted-foreground">{detail}</OverflowText>
          ) : (
            detail
          ))}
        {/* 静音按钮和滑块一行用于调节音量：点在这里（包括轨道、按钮之间的空隙）不切换应用详情。 */}
        <div
          data-no-details
          className={cn(
            "flex items-center gap-1 transition-opacity",
            !hideName && "mt-row-inner",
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
            bubble={
              !hideName ? undefined : volume.muted ? (
                t.common.mute
              ) : (
                <>
                  <RollingNumber value={percent} />%
                </>
              )
            }
          />
          {valueAfterSlider && !hideName && value}
          {hideName && trailing}
        </div>
        {below}
      </div>
    </div>
  );
}
