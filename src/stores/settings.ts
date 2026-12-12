import { emit, listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { create } from "zustand";
import {
  type AppAlias,
  type AppGroup,
  commands,
  type DeviceIcon,
  events,
  type GroupMember,
  type OutputAlias,
  type SavedApp,
  type SavedOutput,
  type Scene,
  type SceneApp,
  type Settings_Serialize as Settings,
} from "@/bindings";
import { initialState } from "@/lib/initial-state";
import { fmt, t } from "@/lib/strings";
import { useUndoStore } from "@/stores/undo";

type SettingsState = {
  settings: Settings | null;
  /** 各项默认值，用于判断是否显示“恢复默认”。 */
  defaults: Settings | null;
  error: string | null;
  load: () => Promise<void>;
  /**
   * 保存设置，返回是否成功。先更新界面，失败时改用后端保存的设置并显示错误。
   * 隐藏图钉时同时把窗口恢复为自动隐藏。
   */
  save: (patch: Partial<Settings>) => Promise<boolean>;
  /** 只更新界面、不写入设置文件，如拖动取色器时预览颜色；松手后再 `save`。 */
  preview: (patch: Partial<Settings>) => void;
  /** 置顶应用，排在已置顶应用之后；同时取消隐藏。 */
  pinApp: (app: SavedApp) => Promise<void>;
  unpinApp: (appId: string) => Promise<void>;
  /** 按新顺序排列置顶应用（拖拽排序）。 */
  reorderPinned: (appIds: string[]) => Promise<void>;
  /** 隐藏应用；同时取消置顶。 */
  hideApp: (app: SavedApp) => Promise<void>;
  unhideApp: (appId: string) => Promise<void>;
  /** 隐藏 / 显示输出设备（设置页“输出设备”）。 */
  setOutputHidden: (output: SavedOutput, hidden: boolean) => Promise<void>;
  /** 重命名输出设备；`alias` 为空或与原名相同时恢复原名。`output.name` 为原名。 */
  renameOutput: (output: SavedOutput, alias: string | null) => Promise<void>;
  /** 设为 / 取消常用设备，新设的排在最后（最多 `MAX_FAVORITE_OUTPUTS` 个）。 */
  setFavoriteOutput: (output: SavedOutput, favorite: boolean) => Promise<void>;
  /** 修改常用设备的图标，`null` 为按设备类型。 */
  setFavoriteIcon: (id: string, icon: DeviceIcon | null) => Promise<void>;
  /** 按新顺序排列常用设备（拖动排序）。 */
  reorderFavorites: (ids: string[]) => Promise<void>;
  /** 新建一个空分组（展开状态），返回其标识；保存失败时为 `null`。 */
  createGroup: () => Promise<string | null>;
  /**
   * 把应用放入分组（离开原来的分组、取消置顶）。`volume` 为应用当前音量，
   * 换算为它在组音量 100% 时的音量，保证放入后实际音量不变。
   */
  addToGroup: (groupId: string, app: SavedApp, volume: number) => Promise<void>;
  removeFromGroup: (appId: string) => Promise<void>;
  /** 组音量变化后记下，组内应用的“100% 时音量”不变。 */
  updateGroup: (groupId: string, patch: Partial<Omit<AppGroup, "id" | "apps">>) => Promise<void>;
  /** 按新顺序排列分组（键盘 Alt+↑ / ↓）。 */
  reorderGroups: (groupIds: string[]) => Promise<void>;
  /** 按新顺序排列组内应用（键盘 Alt+↑ / ↓）。 */
  reorderGroupApps: (groupId: string, appIds: string[]) => Promise<void>;
  /** 单独调节组内某个应用：`volume` 为它的新实际音量，换算后记下。 */
  setMemberVolume: (groupId: string, appId: string, volume: number) => Promise<void>;
  deleteGroup: (groupId: string) => Promise<void>;
  /** 重命名应用；`alias` 为空时恢复原名。 */
  renameApp: (app: SavedApp, alias: string | null) => Promise<void>;
  /** 把当前各应用的音量保存为新场景，返回其标识；保存失败时为 `null`。 */
  createScene: (apps: SceneApp[]) => Promise<string | null>;
  updateScene: (sceneId: string, patch: Partial<Omit<Scene, "id">>) => Promise<void>;
  deleteScene: (sceneId: string) => Promise<void>;
  /**
   * 应用场景后，分组中成员的音量被直接改变：按组音量换算，更新它们在组音量 100% 时的音量，
   * 之后拖动组音量时仍按比例缩放。`volumes` 为（应用标识，新音量）。
   */
  syncGroupMembers: (volumes: [string, number][]) => Promise<void>;
  /**
   * 加入 / 移出增幅器或音量减小（单应用模式）。新加入的为 100%（不放大 / 不减小）；
   * 一个应用只能在一边，加入时从另一边移出。
   */
  addAmpApp: (kind: AmpKind, app: SavedApp) => Promise<void>;
  removeAmpApp: (kind: AmpKind, appId: string) => Promise<void>;
  /** 拖动增幅条 / 减小条：只改后端和界面，不写设置文件。`appId` 为 `null` 时是整体模式。值为百分比。 */
  previewAmpLevel: (kind: AmpKind, appId: string | null, value: number) => void;
  /** 增幅条 / 减小条松手：写进设置。 */
  commitAmpLevel: (kind: AmpKind, appId: string | null, value: number) => Promise<void>;
  /** 加入 / 移出后台静音，新加入的切到后台时静音。 */
  addBackgroundApp: (app: SavedApp) => Promise<void>;
  removeBackgroundApp: (appId: string) => Promise<void>;
  /**
   * 清空应用记录（`apps`）或输出设备记录（`outputs`），成功后给撤销提示。清空的结果经 `onError` 报告
   * （成功为 `null`），撤销失败时也报告。
   */
  clearHistory: (kind: "apps" | "outputs", onError: (message: string | null) => void) => Promise<void>;
};

/** 增幅器（`boost`）或音量减小（`reduce`）。 */
export type AmpKind = "boost" | "reduce";

/** 预览设置（不保存）时发给其他窗口的事件，由前端之间直接收发，后端不参与。 */
const PREVIEW_EVENT = "settings://preview";

/**
 * 主窗口和设置窗口各有一份设置：一个窗口保存后，后端推送 `settings://changed`，
 * 另一个窗口据此更新；预览（拖动取色器）通过 `PREVIEW_EVENT` 同步。两个窗口都要调用一次。
 */
export function useSettingsSync() {
  useEffect(() => {
    const unlisten = [
      events.settingsChanged.listen(() => {
        void commands.getSettings().then((settings) => useSettingsStore.setState({ settings }));
      }),
      listen<Partial<Settings>>(PREVIEW_EVENT, (e) => {
        const current = useSettingsStore.getState().settings;
        if (current) useSettingsStore.setState({ settings: { ...current, ...e.payload } });
      }),
    ];
    return () => unlisten.forEach((p) => void p.then((fn) => fn()));
  }, []);
}

/** 与后端 `config::MAX_FAVORITE_OUTPUTS` 一致。 */
export const MAX_FAVORITE_OUTPUTS = 4;

const without = <T extends { appId: string }>(apps: T[], appId: string) =>
  apps.filter((a) => a.appId !== appId);

/** 新分组 / 场景的默认名称：“分组 1”“分组 2”…，跳过已使用的编号。 */
function nextName(items: { name: string }[], prefix: string): string {
  const used = new Set(items.map((g) => g.name));
  for (let i = 1; ; i++) {
    if (!used.has(`${prefix} ${i}`)) return `${prefix} ${i}`;
  }
}

/** 把删掉的项放回原来的位置（撤销删除用）；之后又加了同一项时不重复放入。 */
function restoreAt<T extends { id: string }>(items: T[], item: T, index: number): T[] {
  if (items.some((i) => i.id === item.id)) return items;
  return [...items.slice(0, index), item, ...items.slice(index)];
}

/** 实际音量换算为组音量 100% 时的音量。组音量为 0 时无法换算，按 100%。 */
function fullVolume(volume: number, groupVolume: number): number {
  return groupVolume > 0 ? Math.min(1, volume / groupVolume) : 1;
}

/** 与后端 `config::AMP_BOOST_MIN` 一致：100% 即原音量。 */
export const AMP_BOOST_MIN = 100;
/** 与后端 `config::AMP_BOOST_MAX`、`AMP_BOOST_MAX_EXTENDED` 一致：默认最高 10 倍，打开“允许最高 1000 倍”后 1000 倍。 */
export const AMP_BOOST_MAX = 1000;
const AMP_BOOST_MAX_EXTENDED = 100_000;

/** 增幅条当前允许的最大值（百分比），与后端 `Settings::amp_boost_max` 一致。 */
export const ampBoostMax = (s: Settings) => (s.ampAllowExtended ? AMP_BOOST_MAX_EXTENDED : AMP_BOOST_MAX);

/** 与后端 `config::REDUCE_RANGE` 一致：100% 即不减小。 */
export const REDUCE_MIN = 1;
export const REDUCE_MAX = 100;

function ampLevelPatch(
  s: Settings,
  kind: AmpKind,
  appId: string | null,
  value: number,
): Partial<Settings> {
  if (kind === "boost") {
    return appId === null
      ? { ampOverallBoost: value }
      : { ampApps: s.ampApps.map((a) => (a.appId === appId ? { ...a, boost: value } : a)) };
  }
  return appId === null
    ? { reduceOverallPercent: value }
    : { reduceApps: s.reduceApps.map((a) => (a.appId === appId ? { ...a, percent: value } : a)) };
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  // 新建窗口时后端已注入设置，首次渲染即可使用；设置只会经由本程序修改，不必再读取。
  settings: initialState?.settings ?? null,
  defaults: initialState?.defaults ?? null,
  error: null,
  load: async () => {
    if (get().settings && get().defaults) return;
    try {
      const [settings, defaults] = await Promise.all([
        commands.getSettings(),
        commands.getDefaultSettings(),
      ]);
      set({ settings, defaults });
    } catch (e) {
      console.error("读取设置失败", e);
      set({ error: t.errors.loadSettings });
    }
  },
  preview: (patch) => {
    const current = get().settings;
    if (current) set({ settings: { ...current, ...patch } });
    // 设置窗口中拖动取色器时，主窗口也跟着预览（见 `useSettingsSync`）。
    void emit(PREVIEW_EVENT, patch);
  },
  save: async (patch) => {
    const previous = get().settings;
    if (!previous) return false;
    // 隐藏图钉后无法再取消定住，先恢复为自动隐藏（标题栏示例、预设都可能隐藏图钉）。
    if (patch.showPinButton === false) void commands.setPinMode("normal");
    const next = { ...previous, ...patch };
    set({ settings: next });
    const result = await commands.setSettings(next);
    if (result.status === "error") {
      // 以后端保存的设置为准，不回滚到自己保存前的快照：那会把之后已成功保存的修改一起抹掉。
      const saved = await commands.getSettings().catch(() => previous);
      set({ settings: saved, error: result.error.message });
      return false;
    }
    set({ error: null });
    return true;
  },
  pinApp: async (app) => {
    const s = get().settings;
    if (!s) return;
    await get().save({
      pinnedApps: [...without(s.pinnedApps, app.appId), app],
      hiddenApps: without(s.hiddenApps, app.appId),
    });
  },
  unpinApp: async (appId) => {
    const s = get().settings;
    if (s) await get().save({ pinnedApps: without(s.pinnedApps, appId) });
  },
  reorderPinned: async (appIds) => {
    const s = get().settings;
    if (!s) return;
    const byId = new Map(s.pinnedApps.map((a) => [a.appId, a]));
    const ordered = appIds.flatMap((id) => byId.get(id) ?? []);
    // 不在新顺序中的（当前没在运行、没显示出来的）置顶应用保留在末尾。
    const rest = s.pinnedApps.filter((a) => !appIds.includes(a.appId));
    await get().save({ pinnedApps: [...ordered, ...rest] });
  },
  hideApp: async (app) => {
    const s = get().settings;
    if (!s) return;
    await get().save({
      hiddenApps: [...without(s.hiddenApps, app.appId), app],
      pinnedApps: without(s.pinnedApps, app.appId),
    });
  },
  unhideApp: async (appId) => {
    const s = get().settings;
    if (s) await get().save({ hiddenApps: without(s.hiddenApps, appId) });
  },
  setOutputHidden: async (output, hidden) => {
    const s = get().settings;
    if (!s) return;
    const rest = s.hiddenOutputs.filter((o) => o.id !== output.id);
    await get().save({ hiddenOutputs: hidden ? [...rest, output] : rest });
  },
  renameOutput: async (output, alias) => {
    const s = get().settings;
    if (!s) return;
    const rest = s.outputAliases.filter((a) => a.id !== output.id);
    const trimmed = alias?.trim();
    const entry: OutputAlias | null =
      trimmed && trimmed !== output.name ? { ...output, alias: trimmed } : null;
    await get().save({ outputAliases: entry ? [...rest, entry] : rest });
  },
  setFavoriteOutput: async (output, favorite) => {
    const s = get().settings;
    if (!s) return;
    const rest = s.favoriteOutputs.filter((o) => o.id !== output.id);
    if (favorite && rest.length >= MAX_FAVORITE_OUTPUTS) return;
    await get().save({
      favoriteOutputs: favorite ? [...rest, { ...output, icon: null }] : rest,
    });
  },
  setFavoriteIcon: async (id, icon) => {
    const s = get().settings;
    if (!s) return;
    await get().save({
      favoriteOutputs: s.favoriteOutputs.map((o) => (o.id === id ? { ...o, icon } : o)),
    });
  },
  reorderFavorites: async (ids) => {
    const s = get().settings;
    if (!s) return;
    const byId = new Map(s.favoriteOutputs.map((o) => [o.id, o]));
    await get().save({ favoriteOutputs: ids.flatMap((id) => byId.get(id) ?? []) });
  },
  createGroup: async () => {
    const id = `group-${Date.now().toString(36)}`;
    const s = get().settings;
    if (!s) return null;
    const group: AppGroup = {
      id,
      name: nextName(s.groups, t.names.defaultGroup),
      apps: [],
      volume: 1,
      expanded: true,
    };
    return (await get().save({ groups: [...s.groups, group] })) ? id : null;
  },
  addToGroup: async (groupId, app, volume) => {
    const s = get().settings;
    const target = s?.groups.find((g) => g.id === groupId);
    if (!s || !target) return;
    const member: GroupMember = {
      appId: app.appId,
      name: app.name,
      fullVolume: fullVolume(volume, target.volume),
    };
    await get().save({
      groups: s.groups.map((g) =>
        g.id === groupId
          ? { ...g, apps: [...without(g.apps, app.appId), member] }
          : { ...g, apps: without(g.apps, app.appId) },
      ),
      // 分组后在组内显示，不再单独置顶。
      pinnedApps: without(s.pinnedApps, app.appId),
    });
  },
  removeFromGroup: async (appId) => {
    const s = get().settings;
    if (!s) return;
    await get().save({ groups: s.groups.map((g) => ({ ...g, apps: without(g.apps, appId) })) });
  },
  updateGroup: async (groupId, patch) => {
    const s = get().settings;
    if (!s) return;
    await get().save({ groups: s.groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)) });
  },
  reorderGroups: async (groupIds) => {
    const s = get().settings;
    if (!s) return;
    const byId = new Map(s.groups.map((g) => [g.id, g]));
    const rest = s.groups.filter((g) => !groupIds.includes(g.id));
    await get().save({ groups: [...groupIds.flatMap((id) => byId.get(id) ?? []), ...rest] });
  },
  reorderGroupApps: async (groupId, appIds) => {
    const s = get().settings;
    if (!s) return;
    await get().save({
      groups: s.groups.map((g) => {
        if (g.id !== groupId) return g;
        const byId = new Map(g.apps.map((a) => [a.appId, a]));
        const rest = g.apps.filter((a) => !appIds.includes(a.appId));
        return { ...g, apps: [...appIds.flatMap((id) => byId.get(id) ?? []), ...rest] };
      }),
    });
  },
  setMemberVolume: async (groupId, appId, volume) => {
    const s = get().settings;
    if (!s) return;
    await get().save({
      groups: s.groups.map((g) =>
        g.id === groupId
          ? {
              ...g,
              apps: g.apps.map((a) =>
                a.appId === appId ? { ...a, fullVolume: fullVolume(volume, g.volume) } : a,
              ),
            }
          : g,
      ),
    });
  },
  deleteGroup: async (groupId) => {
    const s = get().settings;
    const index = s?.groups.findIndex((g) => g.id === groupId) ?? -1;
    if (!s || index < 0) return;
    const group = s.groups[index];
    if (!(await get().save({ groups: s.groups.filter((g) => g.id !== groupId) }))) return;
    useUndoStore.getState().show(fmt(t.undo.groupDissolved, { name: group.name }), () => {
      const now = get().settings;
      if (!now) return;
      // 撤销前成员可能又被放进了别的分组，从那里移回来，一个应用只属于一个分组。
      const ids = new Set(group.apps.map((a) => a.appId));
      const others = now.groups.map((g) => ({ ...g, apps: g.apps.filter((a) => !ids.has(a.appId)) }));
      void get().save({ groups: restoreAt(others, group, index) });
    });
  },
  renameApp: async (app, alias) => {
    const s = get().settings;
    if (!s) return;
    const rest = without(s.appAliases, app.appId);
    const trimmed = alias?.trim();
    // 与原名相同视为恢复原名。
    const entry: AppAlias | null =
      trimmed && trimmed !== app.name ? { appId: app.appId, name: app.name, alias: trimmed } : null;
    await get().save({ appAliases: entry ? [...rest, entry] : rest });
  },
  createScene: async (apps) => {
    const id = `scene-${Date.now().toString(36)}`;
    const s = get().settings;
    if (!s) return null;
    const scene: Scene = { id, name: nextName(s.scenes, t.names.defaultScene), apps };
    return (await get().save({ scenes: [...s.scenes, scene] })) ? id : null;
  },
  updateScene: async (sceneId, patch) => {
    const s = get().settings;
    if (!s) return;
    await get().save({ scenes: s.scenes.map((c) => (c.id === sceneId ? { ...c, ...patch } : c)) });
  },
  deleteScene: async (sceneId) => {
    const s = get().settings;
    const index = s?.scenes.findIndex((c) => c.id === sceneId) ?? -1;
    if (!s || index < 0) return;
    const scene = s.scenes[index];
    if (!(await get().save({ scenes: s.scenes.filter((c) => c.id !== sceneId) }))) return;
    useUndoStore.getState().show(fmt(t.undo.sceneDeleted, { name: scene.name }), () => {
      const now = get().settings;
      if (now) void get().save({ scenes: restoreAt(now.scenes, scene, index) });
    });
  },
  addAmpApp: async (kind, app) => {
    const s = get().settings;
    if (!s) return;
    if (kind === "boost") {
      if (s.ampApps.some((a) => a.appId === app.appId)) return;
      await get().save({
        ampApps: [...s.ampApps, { ...app, boost: AMP_BOOST_MIN }],
        reduceApps: without(s.reduceApps, app.appId),
      });
    } else {
      if (s.reduceApps.some((a) => a.appId === app.appId)) return;
      await get().save({
        reduceApps: [...s.reduceApps, { ...app, percent: REDUCE_MAX }],
        ampApps: without(s.ampApps, app.appId),
      });
    }
  },
  removeAmpApp: async (kind, appId) => {
    const s = get().settings;
    if (!s) return;
    await get().save(
      kind === "boost"
        ? { ampApps: without(s.ampApps, appId) }
        : { reduceApps: without(s.reduceApps, appId) },
    );
  },
  previewAmpLevel: (kind, appId, value) => {
    const s = get().settings;
    if (!s) return;
    get().preview(ampLevelPatch(s, kind, appId, value));
    void (kind === "boost"
      ? commands.setAmpBoost(appId, value)
      : commands.setReducePercent(appId, value));
  },
  commitAmpLevel: async (kind, appId, value) => {
    const s = get().settings;
    if (s) await get().save(ampLevelPatch(s, kind, appId, value));
  },
  addBackgroundApp: async (app) => {
    const s = get().settings;
    if (!s || s.backgroundApps.some((a) => a.appId === app.appId)) return;
    await get().save({ backgroundApps: [...s.backgroundApps, { ...app, action: "mute" }] });
  },
  removeBackgroundApp: async (appId) => {
    const s = get().settings;
    if (s) await get().save({ backgroundApps: without(s.backgroundApps, appId) });
  },
  clearHistory: async (kind, onError) => {
    const s = get().settings;
    const seenApps = kind === "apps" ? (s?.seenApps ?? []) : [];
    const seenOutputs = kind === "outputs" ? (s?.seenOutputs ?? []) : [];
    const result = await (kind === "apps" ? commands.clearAppHistory() : commands.clearOutputHistory());
    onError(result.status === "error" ? result.error.message : null);
    if (result.status !== "ok") return;
    const message = kind === "apps" ? t.undo.appHistoryCleared : t.undo.outputHistoryCleared;
    useUndoStore.getState().show(message, async () => {
      const restored = await commands.restoreHistory(seenApps, seenOutputs);
      if (restored.status === "error") onError(restored.error.message);
    });
  },
  syncGroupMembers: async (volumes) => {
    const s = get().settings;
    if (!s) return;
    const byId = new Map(volumes);
    const touched = s.groups.some((g) => g.apps.some((a) => byId.has(a.appId)));
    if (!touched) return;
    await get().save({
      groups: s.groups.map((g) => ({
        ...g,
        apps: g.apps.map((a) => {
          const volume = byId.get(a.appId);
          return volume === undefined ? a : { ...a, fullVolume: fullVolume(volume, g.volume) };
        }),
      })),
    });
  },
}));
