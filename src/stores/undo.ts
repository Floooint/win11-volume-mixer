import { create } from "zustand";

/** 撤销提示保留的时间，超时后不能再撤销。 */
export const UNDO_MS = 5000;

type UndoState = {
  /** 当前提示；新操作替换旧的，旧的不再能撤销。 */
  current: { message: string; undo: () => void } | null;
  show: (message: string, undo: () => void) => void;
  dismiss: () => void;
};

/** 删除场景、解散分组、清空记录等操作后显示带“撤销”的提示，每个窗口各有一份。 */
export const useUndoStore = create<UndoState>((set) => ({
  current: null,
  show: (message, undo) => set({ current: { message, undo } }),
  dismiss: () => set({ current: null }),
}));
