import { Check, Ellipsis, Headphones, Headset, Laptop, Monitor, Speaker, Tv } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  DeviceIcon,
  OutputButtonStyle,
  OutputDevice,
  OutputKind,
  OutputRole,
} from "@/bindings";
import { Expand } from "@/components/Expand";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { Ripple } from "@/components/Ripple";
import { NOTCH_SPRING } from "@/components/SettingControls";
import { Tooltip } from "@/components/Tooltip";
import { menuData } from "@/lib/context-menu";
import { cn } from "@/lib/utils";
import { t } from "@/lib/strings";

const KIND_ICONS: Record<OutputKind, typeof Speaker> = {
  speakers: Speaker,
  headphones: Headphones,
  display: Monitor,
};

/**
 * 各样式下常用设备按钮的外观：容器、按钮本身、选中块（`SelectionPill`）、选中、未选中（含悬停）。
 * 选中的底色画在滑动的选中块上，按钮本身只管文字颜色。
 * 主窗口的常用设备按钮和设置页的样式预览共用，预览与实际一致。
 */
export const BUTTON_STYLES: Record<
  OutputButtonStyle,
  { group: string; button: string; pill: string; on: string; off: string }
> = {
  // 分段控件：合在一条浅灰底里，选中的一段为卡片色加轻微阴影，像 Win11 设置里的切换控件。
  // 深色主题下底条比卡片更暗、选中段更亮，否则选中段比底条还暗，像凹下去的洞。
  segmented: {
    group: "relative flex min-w-0 flex-1 gap-0.5 rounded-pill bg-muted p-0.5 dark:bg-background",
    button: "h-6 rounded-pill",
    pill: "rounded-pill bg-card shadow-sm dark:bg-accent",
    on: "font-medium text-foreground [&>svg]:text-primary",
    off: "text-muted-foreground hover:text-foreground",
  },
  // 浅色按钮：选中的为浅色强调底，其余没有边框和底色，悬停才出现底色。
  light: {
    group: "relative flex min-w-0 flex-1 gap-0.5",
    button: "h-7 rounded-pill",
    pill: "rounded-pill bg-primary/12",
    on: "font-semibold text-primary",
    off: "text-muted-foreground hover:bg-accent hover:text-foreground",
  },
  // 紧凑图标：只有图标，放在“总音量”标题行右侧。
  compact: {
    group: "relative flex items-center gap-0.5",
    button: "size-7 rounded-pill",
    pill: "rounded-pill bg-primary/14",
    on: "text-primary",
    off: "text-muted-foreground hover:bg-accent hover:text-foreground",
  },
};

/**
 * 常用设备按钮显示什么、多宽（主窗口和设置页的样式预览共用）：紧凑样式只有图标；名称、图标两项都关闭时
 * （只可能来自手动编辑设置文件）仍显示名称，按钮不会是空的。显示名称时平分宽度；只显示图标时不拉伸，挨着排列。
 */
export function favoriteButtonParts(style: OutputButtonStyle, nameSetting: boolean, iconSetting: boolean) {
  const compact = style === "compact";
  const name = !compact && nameSetting;
  return {
    name,
    icon: compact || iconSetting || !name,
    width: !compact && (name ? "min-w-0 flex-1 px-2" : "w-9 shrink-0"),
  };
}

type PillBox = { left: number; top: number; width: number; height: number; animate: boolean };

/**
 * 设备按钮的选中块：放在按钮组最前面，定位到带 `data-on` 的按钮下面。切换设备时带回弹滑过去
 * （同 `NotchSlider`），按下按钮时略微缩小。按钮组尺寸变化或之前没有选中时直接跳到位，不滑动。
 */
export function SelectionPill({ className }: { className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<PillBox | null>(null);
  const measure = (animate: boolean) => {
    const on = ref.current?.parentElement?.querySelector<HTMLElement>(":scope > [data-on]");
    setBox((prev) => {
      if (!on) return prev && null;
      const next = {
        left: on.offsetLeft,
        top: on.offsetTop,
        width: on.offsetWidth,
        height: on.offsetHeight,
        animate: animate && !!prev,
      };
      const same =
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height;
      return same ? prev : next;
    });
  };
  // 每次渲染后检查选中的按钮是否变了。
  useLayoutEffect(() => measure(true));
  useEffect(() => {
    const group = ref.current?.parentElement;
    if (!group) return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(group);
    return () => observer.disconnect();
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden
      style={
        box
          ? {
              left: box.left,
              top: box.top,
              width: box.width,
              height: box.height,
              transitionTimingFunction: NOTCH_SPRING,
            }
          : undefined
      }
      className={cn(
        "pointer-events-none absolute group-has-[button:active:not([aria-disabled=true])]/pill:scale-95",
        box?.animate && "motion-safe:transition-[left,top,width,height,scale] motion-safe:duration-[450ms]",
        !box && "hidden",
        className,
      )}
    />
  );
}

/** 常用设备可选的图标，顺序即设置页中的顺序。 */
export const DEVICE_ICONS: { value: DeviceIcon; label: string; icon: typeof Speaker }[] = [
  { value: "speaker", label: t.deviceIcons.speaker, icon: Speaker },
  { value: "headphones", label: t.deviceIcons.headphones, icon: Headphones },
  { value: "headset", label: t.deviceIcons.headset, icon: Headset },
  { value: "monitor", label: t.deviceIcons.monitor, icon: Monitor },
  { value: "tv", label: t.deviceIcons.tv, icon: Tv },
  { value: "laptop", label: t.deviceIcons.laptop, icon: Laptop },
];

/** 常用设备的图标：选过的用所选图标，否则按设备类型（设备未连接时不知道类型，用扬声器）。 */
export function FavoriteIcon({
  icon,
  kind,
  className,
}: {
  icon: DeviceIcon | null;
  kind: OutputKind | undefined;
  className?: string;
}) {
  const Icon = icon
    ? (DEVICE_ICONS.find((d) => d.value === icon)?.icon ?? Speaker)
    : KIND_ICONS[kind ?? "speakers"];
  return <Icon size={16} aria-hidden className={cn("shrink-0", className)} />;
}

/**
 * 输出设备列表（点击系统音量弹出）。点击设备同时用于播放和通话（系统中的“默认设备”和
 * “默认通信设备”）；“…”中可以只设置其中一项。
 */
export function OutputPicker({
  outputs,
  aliases,
  icons,
  renaming,
  renameField,
  onSelect,
}: {
  outputs: OutputDevice[];
  /** 设备标识 → 重命名。 */
  aliases: Map<string, string>;
  /** 设备标识 → 常用设备选过的图标；没选过的按设备类型显示。 */
  icons: Map<string, DeviceIcon>;
  /** 正在重命名的设备，该行显示 `renameField`。 */
  renaming: string | null;
  renameField: (output: OutputDevice) => ReactNode;
  /** `none` 表示点的是已在使用的设备，只需收起列表。 */
  onSelect: (deviceId: string, role: OutputRole | "none") => void;
}) {
  const [more, setMore] = useState<string | null>(null);
  // 播放和通话不是同一个设备时，标出通话设备。
  const splitRoles = outputs.some((o) => o.isDefault !== o.isCommunications);
  return (
    <ul aria-label={t.common.outputDevices} className="flex flex-col">
      {outputs.map((output) => {
        const name = aliases.get(output.id) ?? output.name;
        return (
          <li
            key={output.id}
            // ↑ / ↓ 在设备之间移动焦点（见 src/lib/keyboard-nav.ts），打开时焦点在当前设备上。
            data-nav="device"
            data-current={output.isDefault || undefined}
            // 右键：复制设备名、重命名（动作由 MainPage 的 onMenuAction 处理）。
            data-menu={menuData([
              { label: t.common.copyDeviceName, value: output.name },
              { separator: true },
              { label: t.common.rename, action: `rename-output:${output.id}` },
              aliases.has(output.id) && {
                label: t.common.resetName,
                action: `reset-output-name:${output.id}`,
              },
            ])}
            className="relative"
          >
            {renaming === output.id && renameField(output)}
            <div className="flex items-center gap-1 rounded-md hover:bg-accent">
              <button
                type="button"
                // 键盘焦点放在这里，Enter 选中；→ 进入这一行到“⋯”（见 src/lib/keyboard-nav.ts）。
                data-nav-main
                // 已同时用于播放和通话时不再设置，只收起列表（避免系统重建一次设备）。
                onClick={() =>
                  onSelect(
                    output.id,
                    output.isDefault && output.isCommunications ? "none" : "all",
                  )
                }
                className={cn(
                  "relative isolate flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pl-2 text-left text-sm",
                  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  output.isDefault ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                <Ripple />
                <FavoriteIcon
                  icon={icons.get(output.id) ?? null}
                  kind={output.kind}
                  className={output.isDefault ? "text-primary" : ""}
                />
                <OverflowText>{name}</OverflowText>
                {splitRoles && output.isCommunications && (
                  <span className="shrink-0 rounded-sm bg-muted px-1 text-11 text-muted-foreground">
                    {t.outputPicker.call}
                  </span>
                )}
                {output.isDefault && (
                  <Check size={14} aria-label={t.common.currentDevice} className="ml-auto shrink-0 text-primary" />
                )}
              </button>
              <IconButton
                label={t.outputPicker.moreOptions}
                aria-expanded={more === output.id}
                onClick={() => setMore(more === output.id ? null : output.id)}
                className="size-7"
              >
                <Ellipsis size={16} />
              </IconButton>
            </div>
            <Expand open={more === output.id} fitWindow={false}>
              <div className="flex flex-wrap gap-1 py-1 pl-8">
                <RoleButton
                  label={t.common.defaultOnly}
                  hint={t.outputPicker.defaultOnlyHint}
                  done={output.isDefault}
                  onClick={() => onSelect(output.id, "default")}
                />
                <RoleButton
                  label={t.common.communicationsOnly}
                  hint={t.outputPicker.communicationsOnlyHint}
                  done={output.isCommunications}
                  onClick={() => onSelect(output.id, "communications")}
                />
              </div>
            </Expand>
          </li>
        );
      })}
    </ul>
  );
}

function RoleButton({
  label,
  hint,
  done,
  onClick,
}: {
  label: string;
  hint: string;
  done: boolean;
  onClick: () => void;
}) {
  // 已是当前设置时用 aria-disabled 而不是 disabled：禁用的按钮收不到悬停，看不到说明。
  return (
    <Tooltip content={hint}>
      <button
        type="button"
        aria-disabled={done}
        onClick={() => !done && onClick()}
        className={cn(
          "relative isolate rounded-md border border-border px-2 py-0.5 text-xs",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          done ? "cursor-default opacity-50" : "hover:bg-accent",
        )}
      >
        <Ripple />
        {label}
      </button>
    </Tooltip>
  );
}
