import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** 正在重命名的分组、应用或场景。 */
export type Renaming = { kind: "group" | "app" | "scene" | "output"; id: string };

/** 与后端 `config::MAX_ALIAS_CHARS` 一致。 */
const MAX_NAME_CHARS = 40;

/**
 * 重命名输入框，覆盖在分组或应用的名称处。回车或失焦完成，Esc 取消。
 * 完成时交出去掉首尾空白的名称（可能为空），取消时交出 `null`。
 */
export function RenameField({
  label,
  initial,
  placeholder,
  onDone,
  className,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  onDone: (name: string | null) => void;
  className?: string;
}) {
  const [name, setName] = useState(initial);
  // Esc 后让输入框失焦，由失焦统一结束；此标记让失焦时按“取消”处理。
  const cancelled = useRef(false);
  // 重命名的对象消失（如应用退出）时输入框随之卸载，收不到失焦事件：卸载时按失焦处理，保存已输入的名称。
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const latest = useRef({ name, onDone });
  latest.current = { name, onDone };
  useEffect(() => {
    const el = inputRef.current;
    return () => {
      // StrictMode 的模拟卸载不会移除元素，只在元素真的离开页面时保存。
      setTimeout(() => {
        if (done.current || !el || el.isConnected) return;
        done.current = true;
        latest.current.onDone(latest.current.name.trim());
      });
    };
  }, []);
  return (
    <input
      ref={inputRef}
      autoFocus
      aria-label={label}
      value={name}
      placeholder={placeholder}
      maxLength={MAX_NAME_CHARS}
      onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => {
        if (done.current) return;
        done.current = true;
        onDone(cancelled.current ? null : name.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className={cn(
        "rounded-md border border-primary/60 bg-background px-2 py-1 text-sm text-foreground shadow-sm",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    />
  );
}
