import { create } from "zustand";
import {
  type AppAudio,
  type AppError,
  type AudioSnapshot,
  commands,
  events,
  type OutputRole,
  type VolumeState,
} from "@/bindings";
import { initialState } from "@/lib/initial-state";

type AudioState = {
  snapshot: AudioSnapshot | null;
  /** 最近一次失败的提示，由界面展示后自动清除。 */
  error: string | null;
  /** 首次获取状态失败的原因。此时没有快照可显示，界面显示错误和“重试”。 */
  loadError: string | null;
  /** 获取初始状态并订阅后端事件，返回取消订阅函数。 */
  connect: () => () => void;
  /** 首次获取失败后重试。 */
  retry: () => Promise<void>;
  // `fade`：这次修改可以渐变（点击音量条、输入数字、静音），开着“音量渐变”时后端逐渐变过去。
  setMasterVolume: (volume: number, fade: boolean) => void;
  setMasterMute: (muted: boolean, fade: boolean) => void;
  setAppVolume: (appId: string, volume: number, fade: boolean) => void;
  setAppMute: (appId: string, muted: boolean, fade: boolean) => void;
  /**
   * 组音量：`apps` 为组内应用及其在组音量 100% 时的音量，按比例缩放后写入。
   * 界面中组内应用的音量同时更新。
   */
  setGroupVolume: (apps: [string, number][], volume: number, fade: boolean) => void;
  setGroupMute: (appIds: string[], muted: boolean, fade: boolean) => void;
  /** 切换默认输出设备。切换后后端推送新设备的完整快照，这里不做乐观更新。 */
  setDefaultOutput: (deviceId: string, role: OutputRole) => Promise<void>;
  clearError: () => void;
};

type CommandResult = { status: "ok"; data: null } | { status: "error"; error: AppError };

/**
 * 按码点比较，与后端 Rust 的字符串比较一致。不能用 `localeCompare`：中文会按拼音排序，
 * 与后端快照的顺序不同，每次更新单个应用时列表都会重新排序。
 */
function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 与后端（`aggregate.rs`）一致：活跃在前，再按名称（不分大小写）、AppId 排序。 */
function sortApps(apps: AppAudio[]): AppAudio[] {
  return [...apps].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      compareCodePoints(a.name.toLowerCase(), b.name.toLowerCase()) ||
      compareCodePoints(a.appId, b.appId),
  );
}

/** 系统音量在“正在写入”记录中的键；应用用 AppId。 */
const MASTER = "\0master";

export const useAudioStore = create<AudioState>((set, get) => {
  /**
   * 正在写入（命令还没返回）的字段，按“目标 + 字段”计数。
   * 这期间后端可能因为其他变化（如应用开始播放）推来读取于写入之前的旧值，
   * 而写入成功后后端不再推送，旧值会一直留在界面上；所以这些字段保留本地值。
   */
  const inFlight = new Map<string, number>();
  const flightKey = (target: string, field: keyof VolumeState) => `${target}\n${field}`;
  const keepPending = (target: string, incoming: VolumeState, local?: VolumeState) => {
    if (!local) return incoming;
    const keep = (field: keyof VolumeState) => inFlight.has(flightKey(target, field));
    if (!keep("volume") && !keep("muted")) return incoming;
    return {
      volume: keep("volume") ? local.volume : incoming.volume,
      muted: keep("muted") ? local.muted : incoming.muted,
    };
  };
  /** 用后端的新快照替换本地快照，正在写入的字段保留本地值。 */
  const mergeSnapshot = (incoming: AudioSnapshot, local: AudioSnapshot | null): AudioSnapshot => {
    if (!local || inFlight.size === 0) return incoming;
    const device =
      incoming.device && local.device?.id === incoming.device.id
        ? {
            ...incoming.device,
            master: keepPending(MASTER, incoming.device.master, local.device.master),
          }
        : incoming.device;
    const localApps = new Map(local.apps.map((a) => [a.appId, a.volume]));
    const apps = incoming.apps.map((a) => {
      const volume = keepPending(a.appId, a.volume, localApps.get(a.appId));
      return volume === a.volume ? a : { ...a, volume };
    });
    return { ...incoming, device, apps };
  };
  const setSnapshot = (snapshot: AudioSnapshot) =>
    set((state) => ({ snapshot: mergeSnapshot(snapshot, state.snapshot) }));

  const update = (fn: (s: AudioSnapshot) => AudioSnapshot) =>
    set((state) => (state.snapshot ? { snapshot: fn(state.snapshot) } : state));

  const applyMaster = (patch: Partial<VolumeState>) =>
    update((s) =>
      s.device ? { ...s, device: { ...s.device, master: { ...s.device.master, ...patch } } } : s,
    );

  const applyApp = (appId: string, patch: Partial<VolumeState>) =>
    update((s) => ({
      ...s,
      apps: s.apps.map((a) =>
        a.appId === appId ? { ...a, volume: { ...a.volume, ...patch } } : a,
      ),
    }));

  const applyUpsert = (app: AppAudio) =>
    update((s) => {
      const local = s.apps.find((a) => a.appId === app.appId);
      const volume = keepPending(app.appId, app.volume, local?.volume);
      if (volume !== app.volume) app = { ...app, volume };
      return { ...s, apps: sortApps([...s.apps.filter((a) => a.appId !== app.appId), app]) };
    });

  const applyRemove = (appId: string) =>
    update((s) => ({ ...s, apps: s.apps.filter((a) => a.appId !== appId) }));

  const refresh = async () => {
    const result = await commands.getSnapshot();
    if (result.status === "ok") {
      setSnapshot(result.data);
      set({ loadError: null });
    }
  };

  const load = async () => {
    const result = await commands.getSnapshot();
    if (result.status === "ok") {
      setSnapshot(result.data);
      set({ error: null, loadError: null });
    } else set({ loadError: result.error.message });
  };

  /**
   * 乐观更新：先改本地状态让界面立即响应，再调用后端。
   * 后端自身修改不推送事件（防回跳），所以失败时需要重新获取快照恢复真实状态。
   */
  const run = async (
    targets: string[],
    field: keyof VolumeState,
    optimistic: () => void,
    call: () => Promise<CommandResult>,
  ) => {
    const keys = targets.map((t) => flightKey(t, field));
    keys.forEach((k) => inFlight.set(k, (inFlight.get(k) ?? 0) + 1));
    optimistic();
    let result: CommandResult;
    try {
      result = await call();
    } finally {
      keys.forEach((k) => {
        const n = (inFlight.get(k) ?? 1) - 1;
        if (n > 0) inFlight.set(k, n);
        else inFlight.delete(k);
      });
    }
    if (result.status === "error") {
      set({ error: result.error.message });
      await refresh();
    }
  };

  return {
    // 新建窗口时后端已注入快照，首次渲染即显示列表。注入到订阅事件之间的变化，
    // 由 `connect` 订阅后重新读取一次补上。
    snapshot: initialState?.snapshot ?? null,
    error: null,
    loadError: null,
    connect: () => {
      // 先订阅再获取快照，避免两者之间的变化丢失。
      const listeners = Promise.all([
        events.audioSnapshot.listen((e) => setSnapshot(e.payload)),
        events.audioMaster.listen((e) =>
          update((s) =>
            s.device
              ? {
                  ...s,
                  device: {
                    ...s.device,
                    master: keepPending(MASTER, e.payload, s.device.master),
                  },
                }
              : s,
          ),
        ),
        events.audioOutputs.listen((e) => update((s) => ({ ...s, outputs: e.payload }))),
        events.audioAppUpsert.listen((e) => applyUpsert(e.payload)),
        events.audioAppRemove.listen((e) => applyRemove(e.payload.appId)),
      ]).catch((e: unknown) => {
        // 订阅失败时仍然加载快照，至少能显示当前状态和“重试”，而不是一直停在骨架屏。
        console.error("订阅音频事件失败", e);
        return [];
      });

      void listeners.then(load);

      return () => {
        listeners.then((unlisten) => unlisten.forEach((fn) => fn()));
      };
    },
    setMasterVolume: (volume, fade) =>
      run(
        [MASTER],
        "volume",
        () => applyMaster({ volume }),
        () => commands.setMasterVolume(volume, fade),
      ),
    setMasterMute: (muted, fade) =>
      run(
        [MASTER],
        "muted",
        () => applyMaster({ muted }),
        () => commands.setMasterMute(muted, fade),
      ),
    setAppVolume: (appId, volume, fade) =>
      run(
        [appId],
        "volume",
        () => applyApp(appId, { volume }),
        () => commands.setAppVolume(appId, volume, fade),
      ),
    setAppMute: (appId, muted, fade) =>
      run(
        [appId],
        "muted",
        () => applyApp(appId, { muted }),
        () => commands.setAppMute(appId, muted, fade),
      ),
    setGroupVolume: (apps, volume, fade) =>
      run(
        apps.map(([appId]) => appId),
        "volume",
        () => apps.forEach(([appId, full]) => applyApp(appId, { volume: full * volume })),
        () => commands.setGroupVolume(apps, volume, fade),
      ),
    setGroupMute: (appIds, muted, fade) =>
      run(
        appIds,
        "muted",
        () => appIds.forEach((appId) => applyApp(appId, { muted })),
        () => commands.setGroupMute(appIds, muted, fade),
      ),
    setDefaultOutput: async (deviceId, role) => {
      const result = await commands.setDefaultOutput(deviceId, role);
      if (result.status === "error") set({ error: result.error.message });
    },
    retry: load,
    clearError: () => {
      if (get().error) set({ error: null });
    },
  };
});
