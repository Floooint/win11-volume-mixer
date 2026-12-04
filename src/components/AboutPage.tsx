import { getName, getVersion } from "@tauri-apps/api/app";
import { Bug, ExternalLink, ImageOff, RefreshCw, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import appIcon from "../../src-tauri/icons/128x128.png";
import { ABOUT, CREDITS, REFERENCES } from "@/about";
import { commands, type DevtoolsTarget } from "@/bindings";
import { IconButton } from "@/components/IconButton";
import { OverflowText } from "@/components/OverflowText";
import { RichText } from "@/components/RichText";
import { Ripple } from "@/components/Ripple";
import { fmt, t } from "@/lib/strings";
import { formatLastSeen } from "@/lib/time";
import { useUpdateStatus } from "@/lib/update";
import { useSettingsStore } from "@/stores/settings";

/** 赞助二维码：src/assets/sponsor/ 下的 wechat.*，没有时为 undefined。 */
const WECHAT_QR = Object.values(
  import.meta.glob<string>("@/assets/sponsor/wechat.{png,jpg,jpeg,webp}", {
    eager: true,
    import: "default",
  }),
)[0];

/** 链接：用默认浏览器打开。留空时正式版不显示，开发模式显示“未填写”。 */
function LinkRow({ title, url, label }: { title: string; url: string; label?: string }) {
  if (!url && !import.meta.env.DEV) return null;
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{title}</span>
      {url ? (
        <button
          type="button"
          onClick={() => void commands.openUrl(url)}
          className="relative isolate inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-primary hover:bg-accent"
        >
          <Ripple />
          <OverflowText>{label ?? url.replace(/^https?:\/\//, "")}</OverflowText>
          <ExternalLink size={12} className="shrink-0" />
        </button>
      ) : (
        <span className="text-xs text-muted-foreground/60">{t.about.notFilled}</span>
      )}
    </div>
  );
}

/** 调试面板（WebView2 开发者工具）可以打开的窗口。 */
const DEBUG_TARGETS: { target: DevtoolsTarget; label: string }[] = [
  { target: "main", label: t.about.debugMain },
  { target: "settings", label: t.about.debugSettings },
];

function InfoRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{title}</span>
      <OverflowText>{children}</OverflowText>
    </div>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="text-center mt-1 text-xs font-medium text-muted-foreground">{children}</h3>;
}

/** 开源许可：盖住整个窗口显示第三方许可原文（scripts/gen-licenses.mjs 生成），按 Esc 或点外面关闭。 */
function LicensesDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string>();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    // 原文较大，打开时才加载。
    void import("@/assets/THIRD_PARTY_LICENSES.txt?raw").then((m) => setText(m.default));
    return () => previous?.focus();
  }, []);

  return (
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else if (e.key === "Tab") {
          // 焦点限制在对话框内，在关闭按钮和许可原文（可用方向键滚动）之间切换。
          e.preventDefault();
          const next = document.activeElement === closeRef.current ? textRef : closeRef;
          next.current?.focus();
        }
      }}
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 motion-safe:animate-page-in"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t.about.licenses}
        className="flex h-full w-full flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none animate-pop-in"
      >
        <div className="flex items-center justify-between py-1.5 pr-1.5 pl-4">
          <h2 className="text-sm font-semibold">{t.about.licenses}</h2>
          <IconButton ref={closeRef} label={t.about.close} onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>
        <pre
          ref={textRef}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto border-t border-border px-4 py-3 text-[11px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {text ?? t.about.licensesLoading}
        </pre>
      </div>
    </div>
  );
}

/** 赞助 */
function Sponsor() {
  const label = fmt(t.about.qrCode, { name: t.about.wechat });
  return (
    <div className="flex flex-col items-center gap-2">
      <p className="self-stretch text-center text-xs whitespace-pre-line text-muted-foreground">
        <RichText text={ABOUT.sponsor.text} />
      </p>
      {/* 随窗口宽度放大，最大 256 px。 */}
      <div className="flex aspect-square w-full max-w-64 items-center justify-center overflow-hidden rounded-lg border border-border bg-white">
        {WECHAT_QR ? (
          <img src={WECHAT_QR} alt={label} className="size-full object-contain" draggable={false} />
        ) : (
          <span className="flex flex-col items-center gap-1 text-xs text-neutral-400">
            <ImageOff size={20} />
            {label}
          </span>
        )}
      </div>
    </div>
  );
}

/** “检查更新”一行：立即联网检测一次，右侧显示结果或上次检查的时间。 */
function UpdateRow() {
  const status = useUpdateStatus();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setChecking(true);
    const result = await commands.checkUpdate();
    setChecking(false);
    setError(result.status === "error" ? result.error.message : null);
  };

  const text = checking
    ? t.about.updateChecking
    : (error ??
      (status?.available && status.latest
        ? fmt(t.about.updateFound, { version: status.latest })
        : status?.lastCheck
          ? fmt(t.about.updateNone, { time: formatLastSeen(status.lastCheck) })
          : null));

  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{t.about.update}</span>
      <span className="flex min-w-0 items-center gap-1.5">
        {text && (
          <OverflowText
            role="status"
            className={error && !checking ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {text}
          </OverflowText>
        )}
        <button
          type="button"
          disabled={checking}
          onClick={() => void check()}
          className="relative isolate inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-primary hover:bg-accent disabled:opacity-60"
        >
          <Ripple disabled={checking} />
          <RefreshCw size={12} aria-hidden className={checking ? "shrink-0 animate-spin" : "shrink-0"} />
          {t.about.updateCheck}
        </button>
      </span>
    </div>
  );
}

/** 有新版本且没有关闭更新提醒时，显示在“关于”页最上方。 */
function UpdateNotice() {
  const status = useUpdateStatus();
  const enabled = useSettingsStore((s) => s.settings?.updateCheck ?? true);
  const save = useSettingsStore((s) => s.save);
  if (!enabled || !status?.available || !status.latest) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-2.5 rounded-lg border border-primary/40 bg-primary/10 p-3.5">
      <div>
        <p className="font-semibold">{fmt(t.about.updateFound, { version: status.latest })}</p>
        <p className="text-xs text-muted-foreground">{fmt(t.about.updateCurrent, { version: status.current })}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void commands.openUrl(`${ABOUT.releases}/latest`)}
          className="relative isolate inline-flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-primary-foreground hover:bg-primary/90"
        >
          <Ripple />
          {t.about.updateOpen}
          <ExternalLink size={12} aria-hidden className="shrink-0" />
        </button>
        <button
          type="button"
          onClick={() => void save({ updateCheck: false })}
          className="relative isolate inline-flex h-8 items-center rounded-md border border-input bg-background px-3 hover:bg-accent/60"
        >
          <Ripple />
          {t.about.updateDisable}
        </button>
      </div>
    </div>
  );
}

function AboutContent({ onQuickStart }: { onQuickStart: () => void }) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);
  useEffect(() => {
    getName().then(setName, () => {});
    getVersion().then(setVersion, () => {});
  }, []);

  const revealSettings = async () => {
    const result = await commands.revealSettingsFile();
    setError(result.status === "error" ? result.error.message : null);
  };
  const openDevtools = async (target: DevtoolsTarget) => {
    const result = await commands.openDevtools(target);
    setError(result.status === "error" ? result.error.message : null);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <img src={appIcon} alt="" className="size-12 shrink-0" draggable={false} />
        <div className="min-w-0">
          <OverflowText className="font-semibold">{name}</OverflowText>
          <p className="text-xs text-muted-foreground">{fmt(t.about.version, { version })}</p>
          <p className="text-xs text-muted-foreground">{ABOUT.tagline}</p>
        </div>
      </div>

      <div className="flex flex-col">
        <InfoRow title={t.about.author}>{ABOUT.author.name}</InfoRow>
        <LinkRow title={t.about.bilibili} url={ABOUT.author.bilibili} />
        <LinkRow title={t.about.homepage} url={ABOUT.homepage} />
        <LinkRow title={t.about.issues} url={ABOUT.issues} />
        <LinkRow title={t.about.releases} url={ABOUT.releases} />
        <UpdateRow />
        <div className="flex min-h-7 items-center justify-between gap-3">
          <span className="shrink-0 text-muted-foreground">{t.about.settingsFile}</span>
          <button
            type="button"
            onClick={() => void revealSettings()}
            className="relative isolate rounded-md px-1.5 py-0.5 text-primary hover:bg-accent"
          >
            <Ripple />
            {t.about.revealSettings}
          </button>
        </div>
        <div className="flex min-h-7 items-center justify-between gap-3">
          <span className="shrink-0 text-muted-foreground">{t.about.quickstart}</span>
          <button
            type="button"
            onClick={onQuickStart}
            className="relative isolate rounded-md px-1.5 py-0.5 text-primary hover:bg-accent"
          >
            <Ripple />
            {t.quickstart.reopen}
          </button>
        </div>
        <div className="flex min-h-7 items-center justify-between gap-3">
          <span className="shrink-0 text-muted-foreground">{t.about.debugPanel}</span>
          <span className="flex items-center gap-1">
            {DEBUG_TARGETS.map(({ target, label }) => (
              <button
                key={target}
                type="button"
                aria-label={fmt(t.about.debugLabel, { name: label })}
                onClick={() => void openDevtools(target)}
                className="relative isolate inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-primary hover:bg-accent"
              >
                <Ripple />
                <Bug size={12} aria-hidden className="shrink-0" />
                {label}
              </button>
            ))}
          </span>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>

      <SubHeading>{t.about.credits}</SubHeading>
      <ul className="flex flex-col">
        {CREDITS.map((item) => (
          <li key={item.name}>
            <button
              type="button"
              onClick={() => void commands.openUrl(item.url)}
              className="relative isolate flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left hover:bg-accent"
            >
              <Ripple />
              <OverflowText>
                {item.name}
                <span className="ml-1.5 text-xs text-muted-foreground">{item.note}</span>
              </OverflowText>
              <span className="shrink-0 text-xs text-muted-foreground">{item.license}</span>
            </button>
          </li>
        ))}
      </ul>
      {REFERENCES.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">{t.about.references}</p>
          <ul className="flex flex-col">
            {REFERENCES.map((item) => (
              <li key={item.name}>
                <button
                  type="button"
                  onClick={() => void commands.openUrl(item.url)}
                  className="relative isolate flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left hover:bg-accent"
                >
                  <Ripple />
                  <OverflowText>{item.name}</OverflowText>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.note}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="mt-1 text-xs text-muted-foreground">
        {fmt(t.about.license, { license: ABOUT.license })}
        {ABOUT.copyright && (
          <>
            <br />
            {ABOUT.copyright}
          </>
        )}
      </p>
      <button
        type="button"
        onClick={() => setShowLicenses(true)}
        className="relative isolate -mt-1 self-start rounded-md px-1 py-0.5 text-xs text-primary hover:bg-accent"
      >
        <Ripple />
        {t.about.licenses}
      </button>
      {showLicenses && <LicensesDialog onClose={() => setShowLicenses(false)} />}

      {(ABOUT.sponsor.enabled || WECHAT_QR) && (
        <>
          <SubHeading>{t.about.sponsor}</SubHeading>
          <Sponsor />
        </>
      )}
    </div>
  );
}

/** 设置窗口的“关于”页：版本、作者、链接、赞助与致谢。 */
export function AboutPage({ onQuickStart }: { onQuickStart: () => void }) {
  return (
    <>
      <UpdateNotice />
      <div className="mt-1.5 rounded-lg border border-border bg-card p-3.5">
        <AboutContent onQuickStart={onQuickStart} />
      </div>
    </>
  );
}
