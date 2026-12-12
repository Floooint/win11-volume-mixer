import type { ComponentProps } from "react";
import { Ripple } from "@/components/Ripple";
import { cn } from "@/lib/utils";

const FOCUS_RING = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * 实心按钮，按下有波纹：`primary` 为强调色底（主要操作），`secondary` 为卡片底加边框。
 * 各处大小不同，尺寸、字号由 `className` 补充。
 */
export function Button({
  variant = "secondary",
  className,
  children,
  ...props
}: ComponentProps<"button"> & { variant?: "primary" | "secondary" }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "relative isolate rounded-md",
        variant === "primary"
          ? "bg-primary font-medium text-primary-foreground hover:bg-primary/90"
          : "border border-border bg-card hover:bg-accent",
        FOCUS_RING,
        className,
      )}
    >
      <Ripple />
      {children}
    </button>
  );
}

/**
 * 文字链接样式的按钮：强调色文字，悬停浅底，按下有波纹。字号、排列由 `className` 补充。
 * `aria-disabled` 时显示为灰色、不响应悬停（用它而不是 `disabled`：禁用的按钮收不到悬停，看不到提示）。
 */
export function LinkButton({ className, children, disabled, ...props }: ComponentProps<"button">) {
  const inactive = props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return (
    <button
      type="button"
      disabled={disabled}
      {...props}
      className={cn(
        "relative isolate rounded-md px-1.5 py-0.5",
        inactive ? "cursor-default text-muted-foreground/60" : "text-primary hover:bg-accent",
        FOCUS_RING,
        className,
      )}
    >
      <Ripple disabled={disabled || inactive} />
      {children}
    </button>
  );
}
