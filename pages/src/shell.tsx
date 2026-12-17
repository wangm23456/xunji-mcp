import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { apiGet, apiPost, ApiError, type SyncResult, type SyncStatus } from "./api.ts";
import { useAuth } from "./auth.tsx";
import { formatStamp } from "./dates.ts";
import { SYNC_STATUS } from "./format.ts";
import { ThemeSwitch } from "./theme.tsx";

const TABS = [
  { to: "/", label: "今日", end: true },
  { to: "/workouts", label: "训练", end: false },
  { to: "/diet", label: "饮食", end: false },
  { to: "/body", label: "身体", end: false },
  { to: "/reports", label: "报告", end: false },
];

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export function Shell() {
  const { lock } = useAuth();
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancel = false;
    apiGet<SyncStatus>("/api/sync/status")
      .then((payload) => {
        if (!cancel) setSync(payload);
      })
      .catch(() => {
        if (!cancel) setSync(null);
      });
    return () => {
      cancel = true;
    };
  }, []);

  async function syncNow() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await apiPost<SyncResult>("/sync");
      setSync(await apiGet<SyncStatus>("/api/sync/status"));
      const status = SYNC_STATUS[result.status ?? ""] ?? result.status ?? "完成";
      setMessage(`${result.date ?? ""} ${status}`.trim());
    } catch (reason) {
      setMessage(reason instanceof ApiError ? reason.message : "同步失败。");
    } finally {
      setBusy(false);
    }
  }

  const latest = sync?.runs[0];

  return (
    <div className="min-h-dvh">
      <a href="#content" className="skip">
        跳到内容
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-3 sm:gap-3">
          <div className="mr-auto">
            <p className="text-lg font-semibold leading-none">训记</p>
            <p className="mt-1 text-xs text-muted">训练 · 饮食 · 身体</p>
          </div>
          <nav className="hidden items-center rounded-full bg-bg p-1 sm:flex" aria-label="页面">
            {TABS.map((tab) => (
              <NavLink
                key={tab.to}
                to={tab.to}
                end={tab.end}
                className={({ isActive }) => `rounded-full px-3 py-1.5 text-sm ${isActive ? "bg-surface font-medium shadow-sm" : "text-muted"}`}
              >
                {tab.label}
              </NavLink>
            ))}
          </nav>
          <button type="button" onClick={() => void syncNow()} disabled={busy} className="rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50">
            {busy ? "同步中" : "同步"}
          </button>
          <p className="hidden text-xs text-muted lg:block" role="status">
            {message ?? (latest ? `上次${SYNC_STATUS[latest.status] ?? latest.status} · ${formatStamp(latest.finishedAt)}` : "还没有同步")}
          </p>
          <ThemeSwitch />
          <button type="button" onClick={lock} className="rounded-full px-3 py-1.5 text-sm ring-1 ring-line">
            锁定
          </button>
        </div>
      </header>
      <main id="content" className="mx-auto max-w-6xl px-4 py-5 pb-24 sm:pb-8">
        <ScrollToTop />
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden" aria-label="页面">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) => `flex min-h-14 items-center justify-center text-sm ${isActive ? "font-semibold text-accent" : "text-muted"}`}
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
