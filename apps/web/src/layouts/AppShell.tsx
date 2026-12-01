import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Lightbulb, LogOut, Menu, Settings, X } from "lucide-react";
import { useAuth } from "../lib/auth";
import { api } from "../lib/api";
import { useL } from "../lib/l";
import type { UpdateStatus } from "../admin/UpdatesPage";
import { useBranding } from "../lib/theme";
import { visibleNav } from "../modules/registry";
import { BrandMark, LanguageToggle } from "../components/ui";
import { NotificationBell } from "../components/NotificationBell";
import { NotificationPopup } from "../components/NotificationPopup";
import { TimerBar } from "../modules/tasks/timer";

const OPEN_KEY = "hexa.nav.open";
const readOpen = (): string[] | null => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null"); } catch { return null; } };
const DISMISS_KEY = "hexa.update.dismissed";
const readDismissed = (): string | null => { try { return localStorage.getItem(DISMISS_KEY); } catch { return null; } };

export default function AppShell() {
  const { t } = useTranslation();
  const { me, can, logout } = useAuth();
  const brand = useBranding();
  const l = useL();
  const nav = visibleNav(can);
  const { pathname } = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [open, setOpen] = useState<string[]>(() => readOpen() ?? ["team"]);
  const canUpdate = can("admin.updates.install");
  const upd = useQuery({
    queryKey: ["update-status"],
    queryFn: () => api<UpdateStatus>("/api/update/status"),
    enabled: canUpdate,
    staleTime: 5 * 60_000,
  });
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  const updateTarget = canUpdate && upd.data?.updateAvailable ? upd.data.target : null;
  const showBanner = Boolean(updateTarget && updateTarget !== dismissed);
  // Dismissal is remembered per version: a newer release shows the banner again.
  const dismissBanner = () => {
    try { if (updateTarget) localStorage.setItem(DISMISS_KEY, updateTarget); } catch { /* ignore */ }
    setDismissed(updateTarget);
  };

  useEffect(() => setDrawer(false), [pathname]);
  // Keep the module that holds the current page expanded.
  useEffect(() => {
    const m = nav.find((x) => x.items.some((i) => pathname === i.path || pathname.startsWith(i.path + "/")));
    if (m && !open.includes(m.key)) setOpen((o) => [...o, m.key]);
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(OPEN_KEY, JSON.stringify(open)); } catch { /* ignore */ } }, [open]);

  const toggle = (k: string) => setOpen((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]));
  const isAdmin = can("admin.users.view", "admin.groups.manage", "admin.integrations.view", "admin.branding.view", "admin.audit.view");

  const sidebar = (
    <aside className="glass flex h-full w-72 flex-col p-4" aria-label="Navigation">
      <div className="mb-5 flex items-center gap-3 px-1">
        <BrandMark name={brand.appName} logoUrl={brand.logoUrl} />
        <div className="truncate text-base font-semibold tracking-tight">{brand.appName}</div>
      </div>
      <nav className="-mr-2 flex-1 space-y-1 overflow-auto pr-2">
        {nav.map((m) => {
          const expanded = open.includes(m.key);
          return (
            <div key={m.key}>
              <button className="nav-item w-full" onClick={() => toggle(m.key)} aria-expanded={expanded}>
                <m.icon size={17} />
                <span className="flex-1 text-left font-medium">{t(m.labelKey)}</span>
                <ChevronDown size={15} style={{ transform: expanded ? "rotate(180deg)" : undefined, transition: "transform .2s" }} />
              </button>
              {expanded && (
                <div className="ml-4 mt-1 space-y-0.5 border-l border-white/10 pl-2">
                  {m.items.map((i) => (
                    <NavLink key={i.path} to={i.path} end className={({ isActive }) => `nav-item ${isActive ? "active" : ""} ${i.upcoming ? "upcoming" : ""}`}>
                      <i.icon size={15} />
                      <span className="flex-1">{t(i.labelKey)}</span>
                      {i.upcoming && <span className="text-[10px] uppercase tracking-wide text-muted">{t("common.soon")}</span>}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
        {can("evolutions.view", "evolutions.edit") && (
          <NavLink to="/evolutions" className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
            <Lightbulb size={16} /> <span>{t("nav.evolutions")}</span>
          </NavLink>
        )}
        {isAdmin && (
          <NavLink to="/admin" className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
            <Settings size={16} /> <span>{t("common.admin")}</span>
          </NavLink>
        )}
        <div className="flex items-center gap-2 px-1">
          <div className="grid h-8 w-8 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: "linear-gradient(135deg, var(--brand), var(--brand-2))" }}>
            {(me.user?.name ?? "?").slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{me.user?.name}</div>
            <div className="truncate text-xs text-muted">{me.user?.email}</div>
          </div>
          {me.user?.kind === "staff" && <NotificationBell up />}
          <button className="btn !p-2" onClick={() => void logout()} title={t("common.logout")} aria-label={t("common.logout")}><LogOut size={15} /></button>
        </div>
        <div className="px-1"><LanguageToggle onChange={(l) => void api("/api/auth/locale", { body: { locale: l } })} /></div>
      </div>
    </aside>
  );

  return (
    <div className="relative flex h-full">
      <div className="canvas" />
      <div className="relative z-10 hidden p-3 lg:block">{sidebar}</div>
      {drawer && (
        <div className="drawer fixed inset-0 z-40 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)} style={{ background: "rgb(0 0 0 / .5)" }}>
          <div className="h-full p-3">{sidebar}</div>
        </div>
      )}
      <main className="relative z-10 min-w-0 flex-1 overflow-auto">
        <div className="sticky top-0 z-20 flex items-center gap-3 p-3 lg:hidden">
          <button className="btn !p-2" onClick={() => setDrawer((d) => !d)} aria-label="Menu">{drawer ? <X size={18} /> : <Menu size={18} />}</button>
          <BrandMark name={brand.appName} logoUrl={brand.logoUrl} size={28} />
          <span className="flex-1 font-semibold">{brand.appName}</span>
          {me.user?.kind === "staff" && <NotificationBell />}
        </div>
        {showBanner && (
          <div className="glass mx-3 mt-1 flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm lg:mx-5">
            <span className="flex-1">{l(`Une mise à jour (v${updateTarget}) est disponible`, `An update (v${updateTarget}) is available`)}</span>
            <Link to="/admin/updates" className="font-medium underline">{l("Voir la mise à jour", "View update")}</Link>
            <button className="btn !p-1.5" onClick={dismissBanner} aria-label={l("Masquer", "Dismiss")}><X size={14} /></button>
          </div>
        )}
        <div className="w-full p-3 lg:p-5"><Outlet /></div>
        {me.user?.kind === "staff" && <NotificationPopup />}
      </main>
      <TimerBar />
    </div>
  );
}
