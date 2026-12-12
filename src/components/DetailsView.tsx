import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type AppDetails, commands, events } from "@/bindings";
import { AppAvatar } from "@/components/AppAvatar";
import { Tooltip } from "@/components/Tooltip";
import { useApplyAccent, useSystemAccent } from "@/lib/accent";
import { soundCount } from "@/lib/app-details";
import { menuData, onMenuAction } from "@/lib/context-menu";
import { formatLastSeen } from "@/lib/time";
import { cn } from "@/lib/utils";
import { fmt, t } from "@/lib/strings";

/** 一行信息。值可以选择，右键菜单中有“复制文字”（见 src/lib/context-menu.ts）。 */
function Field({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 break-all text-foreground select-text",
          mono && "font-mono text-11",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/** 路径：点击在资源管理器中打开所在文件夹并选中该文件（不打开文件本身）。 */
function PathLink({ path }: { path: string }) {
  return (
    <Tooltip content={t.common.openFolder}>
      <a
        href="#"
        draggable={false}
        data-menu={menuData([
          { label: t.common.copyPath, value: path },
          { label: t.common.openFolder, action: "reveal" },
        ])}
        onClick={(e) => {
          e.preventDefault();
          void commands.revealInFolder(path);
        }}
        className="text-primary underline-offset-2 select-text hover:underline"
      >
        {path}
      </a>
    </Tooltip>
  );
}

/**
 * 应用详情浮窗（`details` 窗口）的内容。首次加载时读取要显示的应用，之后通过
 * `details://show` 事件更新；每次渲染完成后报告内容高度，后端据此定位并显示窗口。
 */
export function DetailsView() {
  const [details, setDetails] = useState<AppDetails | null>(null);
  const [deviceNames, setDeviceNames] = useState<Map<string, string>>(new Map());
  const [accent, setAccent] = useState<string | null>(null);
  const system = useSystemAccent();
  useApplyAccent(accent, system);
  const contentRef = useRef<HTMLDivElement>(null);

  // 右键菜单“打开所在文件夹”。
  useEffect(
    () =>
      onMenuAction((action) => {
        const path = details?.app.exePath;
        if (action === "reveal" && path) void commands.revealInFolder(path);
      }),
    [details],
  );

  useEffect(() => {
    // 窗口尺寸即内容尺寸，不需要滚动条（尺寸调整的瞬间也不闪出滚动条）。
    document.documentElement.style.overflow = "hidden";
    // 会话所在设备的名称（用户起的名称优先）与详情一起更新，渲染后报告的高度才准确。
    const show = async (next: AppDetails) => {
      const [snapshot, settings] = await Promise.all([commands.getSnapshot(), commands.getSettings()]);
      const outputs = snapshot.status === "ok" ? snapshot.data.outputs : [];
      setDeviceNames(
        new Map([
          ...outputs.map((o): [string, string] => [o.id, o.name]),
          ...settings.outputAliases.map((a): [string, string] => [a.id, a.alias]),
        ]),
      );
      setDetails(next);
    };
    const unlisten = events.detailsShow.listen((e) => void show(e.payload.details));
    void commands.getAppDetails().then((current) => current && show(current));
    void commands.getSettings().then((settings) => setAccent(settings.accent));
    return () => void unlisten.then((fn) => fn());
  }, []);

  // 每次内容变化（包括再次显示同一个应用）都要报告高度，后端收到后才显示窗口。
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!details || !content) return;
    const frame = requestAnimationFrame(
      () => void commands.detailsReady(Math.ceil(content.getBoundingClientRect().height)),
    );
    return () => cancelAnimationFrame(frame);
  }, [details]);

  if (!details) return null;
  const { app, alias } = details;
  const percent = Math.round(app.volume.volume * 100);
  const sounds = soundCount(app);
  return (
    <div ref={contentRef} className="flex flex-col gap-3 p-3 text-xs">
      <div className="flex items-center gap-3">
        <AppAvatar key={app.icon ?? ""} app={app} />
        <div className="min-w-0">
          <p className="break-all text-sm font-semibold select-text">{alias ?? app.name}</p>
          {alias && <p className="break-all text-muted-foreground select-text">{fmt(t.details.originalName, { name: app.name })}</p>}
        </div>
      </div>
      <dl className="flex flex-col gap-1.5">
        {app.processName && <Field label={t.details.processName}>{app.processName}</Field>}
        {app.exePath && (
          <Field label={t.details.path}>
            <PathLink path={app.exePath} />
          </Field>
        )}
        <Field label={t.details.appId} mono>
          {app.appId}
        </Field>
        <Field label={t.details.state}>
          {(details.running
            ? [
                app.active ? t.common.playing : t.details.notPlaying,
                app.volume.muted ? t.common.muted : fmt(t.details.volume, { percent }),
                sounds > 1 ? fmt(t.common.soundCount, { count: sounds }) : null,
              ]
            : // 设置页“应用”列表中没在运行的应用：没有音量可显示。
              [
                details.lastSeen === null
                  ? t.details.notRunning
                  : fmt(t.settings.appList.lastSeen, { time: formatLastSeen(details.lastSeen) }),
              ]
          )
            .filter(Boolean)
            .join(" · ")}
        </Field>
        {details.running && app.sessions.length > 0 && (
          <Field label={t.details.sessions}>
            <ul className="flex flex-col gap-1.5">
              {app.sessions.map((s) => (
                <li key={`${s.pid}|${s.deviceId}|${s.guid}|${s.grouping}`}>
                  <p>
                    {[
                      s.active ? t.common.playing : t.details.notPlaying,
                      deviceNames.get(s.deviceId) ?? t.names.unknownDevice,
                      fmt(t.details.pid, { pid: s.pid }),
                    ].join(" · ")}
                  </p>
                  <p className="font-mono text-11 text-muted-foreground">
                    {fmt(t.details.sessionGuid, { guid: s.guid ?? t.details.defaultSession })}
                  </p>
                  <p className="font-mono text-11 text-muted-foreground">
                    {fmt(t.details.grouping, { grouping: s.grouping })}
                  </p>
                </li>
              ))}
            </ul>
          </Field>
        )}
      </dl>
    </div>
  );
}
