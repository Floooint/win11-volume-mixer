import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Ripple } from "@/components/Ripple";
import { cn } from "@/lib/utils";

const BUTTON = cn(
  "relative isolate h-7 rounded-md px-3 text-xs transition-colors",
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
);

/**
 * 确认窗口：盖住整个窗口，点“取消”、按 Esc 或点外面关闭。
 * 打开时焦点在“取消”上，误按回车不会直接执行；Tab 只在两个按钮之间切换，关闭后焦点回到原处。
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    return () => previous?.focus();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const next = document.activeElement === cancelRef.current ? confirmRef : cancelRef;
      next.current?.focus();
    }
  };

  // 放到 body 下：放在页面里时，页面淡入动画的 transform 会让 `fixed` 只盖住页面那一块。
  return createPortal(
    <div
      onKeyDown={onKeyDown}
      // 点在窗口外的遮罩上取消。
      onPointerDown={(e) => e.target === e.currentTarget && onCancel()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6 motion-safe:animate-page-in"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="w-full max-w-80 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg animate-pop-in"
      >
        <h2 id={titleId} className="text-sm font-semibold">
          {title}
        </h2>
        <div id={bodyId} className="mt-1.5 flex flex-col gap-1 text-xs text-muted-foreground">
          {children}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className={cn(BUTTON, "border border-border bg-card hover:bg-accent")}
          >
            <Ripple />
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className={cn(BUTTON, "bg-primary font-medium text-primary-foreground hover:bg-primary/90")}
          >
            <Ripple />
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
