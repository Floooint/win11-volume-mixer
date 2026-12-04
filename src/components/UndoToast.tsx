import { useEffect } from "react";
import { t } from "@/lib/strings";
import { UNDO_MS, useUndoStore } from "@/stores/undo";
import { OverflowText } from "@/components/OverflowText";

export function UndoToast() {
  const current = useUndoStore((s) => s.current);
  const dismiss = useUndoStore((s) => s.dismiss);

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(dismiss, UNDO_MS);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  if (!current) return null;
  return (
    <div
      role="status"
      className="absolute inset-x-3 bottom-3 z-50 flex items-center gap-2 rounded-lg border border-border bg-card py-1.5 pr-1.5 pl-3 text-xs shadow-lg"
    >
      <OverflowText className="flex-1">{current.message}</OverflowText>
      <button
        type="button"
        onClick={() => {
          dismiss();
          current.undo();
        }}
        className="shrink-0 rounded-sm px-2 py-1 font-semibold text-primary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {t.common.undo}
      </button>
    </div>
  );
}
