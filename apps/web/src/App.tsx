import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AuthProvider } from "./lib/auth";
import { useBranding } from "./lib/theme";
import { setLanguage } from "./i18n";
import { NAV_ALL } from "./modules/registry";
import { useDemoMode } from "./lib/license";
import Login from "./pages/Login";
import AppShell from "./layouts/AppShell";
import AdminLayout from "./admin/AdminLayout";
import ClientShell from "./portal/ClientShell";
import SetPassword from "./portal/SetPassword";
import SuspendedScreen from "./components/SuspendedScreen";
import { useLicense } from "./lib/license";

// Every page is its own chunk. Access is still checked by the route guards below and by the server; a chunk is just code.
const UsersPage = lazy(() => import("./admin/UsersPage"));
const GroupsPage = lazy(() => import("./admin/GroupsPage"));
const AuditPage = lazy(() => import("./admin/InfoPages").then((m) => ({ default: m.AuditPage })));
const IntegrationPage = lazy(() => import("./admin/InfoPages").then((m) => ({ default: m.IntegrationPage })));
const TenantPage = lazy(() => import("./admin/InfoPages").then((m) => ({ default: m.TenantPage })));
const DashboardsPage = lazy(() => import("./modules/team/DashboardsPage"));
const MeetingPage = lazy(() => import("./modules/team/MeetingPage"));
const ConnectPage = lazy(() => import("./modules/mytools/ConnectPage"));
const TimesheetPage = lazy(() => import("./modules/mytools/TimesheetPage"));
const ExpensesPage = lazy(() => import("./modules/mytools/ExpensesPage"));
const TimeTypesPage = lazy(() => import("./admin/TimeTypesPage"));
const BillingAdminPage = lazy(() => import("./admin/BillingAdminPage"));
const ClassesPage = lazy(() => import("./admin/ClassesPage"));
const UpdatesPage = lazy(() => import("./admin/UpdatesPage"));
const MassMailingPage = lazy(() => import("./modules/mailing/MassMailingPage"));
const UnsubscribePage = lazy(() => import("./modules/mailing/UnsubscribePage"));
const ContractsPage = lazy(() => import("./modules/accounting/ContractsPage"));
const ServicesPage = lazy(() => import("./modules/accounting/ServicesPage"));
const KbPage = lazy(() => import("./modules/mytools/KnowledgePages").then((m) => ({ default: m.KbPage })));
const ProceduresPage = lazy(() => import("./modules/mytools/KnowledgePages").then((m) => ({ default: m.ProceduresPage })));
const EvolutionsPage = lazy(() => import("./modules/evolutions/EvolutionsPage"));
const DocsPage = lazy(() => import("./modules/command/DocsPage"));
const PipelinePage = lazy(() => import("./modules/tasks/PipelinePage"));
const TasksPage = lazy(() => import("./modules/tasks/TasksPage"));
const ClientsPage = lazy(() => import("./modules/clients/ClientsPage"));
const TrackingPage = lazy(() => import("./modules/clients/TrackingPage"));
const ClientDetail = lazy(() => import("./modules/clients/ClientDetail"));
const WeeklyBilledPage = lazy(() => import("./modules/accounting/WeeklyBilledPage"));
const ClientTimePage = lazy(() => import("./modules/accounting/ClientTimePage"));
const InvoicesPage = lazy(() => import("./modules/accounting/InvoicesPage"));
const ApprovalsPage = lazy(() => import("./modules/accounting/ApprovalsPage"));
const VendorsPage = lazy(() => import("./modules/accounting/VendorsPage"));
const ClientBillsPage = lazy(() => import("./modules/accounting/ClientBillsPage"));
const ClientBillStaffDetail = lazy(() => import("./modules/accounting/ClientBillStaffDetail"));
const HrPage = lazy(() => import("./modules/hr/HrPage"));
const ClientHome = lazy(() => import("./portal/ClientHome"));
const ClientInvoices = lazy(() => import("./portal/ClientInvoices"));
const ClientContracts = lazy(() => import("./portal/ClientContracts"));
const ClientBills = lazy(() => import("./portal/ClientBills"));
const ClientBillDetail = lazy(() => import("./portal/ClientBillDetail"));
const ClientSettings = lazy(() => import("./portal/ClientSettings"));

/** Small accessible fallback; sits inside the shell so the menu stays put while a page loads. */
function Wait({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div role="status" aria-live="polite" className="glass p-8 text-center text-sm text-muted">…</div>}>{children}</Suspense>;
}

function DemoBanner() {
  const demo = useDemoMode();
  if (!demo) return null;
  return <div role="note" className="demo-banner">Démo — données fictives</div>;
}

export default function App() {
  return <><DemoBanner /><AppBody /></>;
}

function AppBody() {
  useBranding(); // applies the tenant's colors to the whole app, including the login screen
  const { pathname } = useLocation();
  const license = useLicense();
  // Public page opened from the unsubscribe link of a mass email: no sign-in, no license screen (the law requires the way out to keep working).
  const unsub = /^\/desabonnement\/([^/]+)\/?$/.exec(pathname);
  if (unsub) return <Wait><UnsubscribePage token={decodeURIComponent(unsub[1]!)} /></Wait>;
  if (!license.usable) return <SuspendedScreen />; // suspended, expired or unverified: nothing else is shown, signed in or not
  if (pathname === "/set-password") return <SetPassword />; // opened from the welcome email, before any sign-in
  return (
    <AuthProvider>
      {({ me, can }) => (me.stage !== "ready" ? <Login /> : me.user?.kind === "client" ? <ClientSigned userLocale={me.user.locale} billRole={me.user.billRole} can={can} /> : <Signed userLocale={me.user?.locale} can={can} />)}
    </AuthProvider>
  );
}

/** Page for each sidebar path. The right check is repeated here so a typed URL is refused too. */
const PAGES: Record<string, ReactNode> = {
  "/team": <Wait><DashboardsPage /></Wait>, "/team/meeting": <Wait><MeetingPage /></Wait>,
  "/my/calendar": <Wait><ConnectPage kind="calendar" /></Wait>, "/my/mail": <Wait><ConnectPage kind="mail" /></Wait>, "/my/timesheet": <Wait><TimesheetPage /></Wait>, "/my/expenses": <Wait><ExpensesPage /></Wait>, "/my/kb": <Wait><KbPage /></Wait>, "/my/procedures": <Wait><ProceduresPage /></Wait>,
  "/command/pipeline": <Wait><PipelinePage /></Wait>,
  "/clients": <Wait><ClientsPage /></Wait>, "/tracking": <Wait><TrackingPage /></Wait>, "/tasks": <Wait><TasksPage /></Wait>, "/docs": <Wait><DocsPage /></Wait>,
  "/accounting/invoices": <Wait><InvoicesPage /></Wait>, "/accounting/weekly-billed": <Wait><WeeklyBilledPage /></Wait>, "/accounting/client-time": <Wait><ClientTimePage /></Wait>, "/accounting/contracts": <Wait><ContractsPage /></Wait>, "/services": <Wait><ServicesPage /></Wait>, "/accounting/approvals": <Wait><ApprovalsPage /></Wait>, "/accounting/vendors": <Wait><VendorsPage /></Wait>, "/accounting/client-bills": <Wait><ClientBillsPage /></Wait>, "/hr": <Wait><HrPage /></Wait>, "/evolutions": <Wait><EvolutionsPage /></Wait>,
};

function Signed({ userLocale, can }: { userLocale?: "fr" | "en"; can: (...k: string[]) => boolean }) {
  const { t } = useTranslation();
  // The saved per-user language applies once after sign-in, unless the user already picked one on this device.
  useEffect(() => {
    try { if (userLocale && !localStorage.getItem("hexa.lang")) setLanguage(userLocale); } catch { /* ignore */ }
  }, [userLocale]);

  const denied = <div className="glass p-8 text-center text-sm text-muted">{t("errors.forbidden")}</div>;
  const adminHome = can("admin.users.view") ? "users" : can("admin.integrations.view") ? "integrations/o365" : can("admin.branding.view") ? "tenant" : "audit";
  const items = NAV_ALL.flatMap((s) => s.items);
  const first = items.find((i) => can(...(Array.isArray(i.permission) ? i.permission : [i.permission])));

  return (
    <Routes>
      <Route element={<AppShell />}>
        {items.map((i) => <Route key={i.path} path={i.path} element={can(...(Array.isArray(i.permission) ? i.permission : [i.permission])) ? PAGES[i.path] : denied} />)}
        <Route path="/accounting/client-bills/:id" element={can("accounting.clientbills.view", "accounting.clientbills.manage") ? <Wait><ClientBillStaffDetail /></Wait> : denied} />
        <Route path="/clients/:id" element={can("clients.view") ? <Wait><ClientDetail /></Wait> : denied} />
      </Route>
      <Route path="/admin" element={<AdminLayout />}>
        <Route index element={<Navigate to={adminHome} replace />} />
        <Route path="users" element={can("admin.users.view") ? <Wait><UsersPage /></Wait> : denied} />
        <Route path="groups" element={can("admin.users.view") ? <Wait><GroupsPage /></Wait> : denied} />
        <Route path="integrations/:provider" element={can("admin.integrations.view") ? <Wait><IntegrationPage /></Wait> : denied} />
        <Route path="tenant" element={can("admin.branding.view") ? <Wait><TenantPage /></Wait> : denied} />
        <Route path="time" element={can("admin.time.manage") ? <Wait><TimeTypesPage /></Wait> : denied} />
        <Route path="billing" element={can("accounting.invoices.manage") ? <Wait><BillingAdminPage /></Wait> : denied} />
        <Route path="classes" element={can("admin.classes.manage") ? <Wait><ClassesPage /></Wait> : denied} />
        <Route path="audit" element={can("admin.audit.view") ? <Wait><AuditPage /></Wait> : denied} />
        <Route path="updates" element={can("admin.updates.install") ? <Wait><UpdatesPage /></Wait> : denied} />
        <Route path="mailing" element={can("mailing.mass.send") ? <Wait><MassMailingPage /></Wait> : denied} />
      </Route>
      <Route path="*" element={<Navigate to={first?.path ?? "/admin"} replace />} />
    </Routes>
  );
}

/** Client portal users: their own shell and pages; anything else goes back to the home page. */
function ClientSigned({ userLocale, billRole, can }: { userLocale?: "fr" | "en"; billRole?: "entry" | "approver" | null; can: (...k: string[]) => boolean }) {
  const { t } = useTranslation();
  useEffect(() => {
    try { if (userLocale && !localStorage.getItem("hexa.lang")) setLanguage(userLocale); } catch { /* ignore */ }
  }, [userLocale]);
  const denied = <div className="glass p-8 text-center text-sm text-muted">{t("errors.forbidden")}</div>;
  return (
    <Routes>
      <Route element={<ClientShell />}>
        <Route index element={can("clientportal.view") ? <Wait><ClientHome /></Wait> : denied} />
        <Route path="/invoices" element={can("clientportal.invoices.view") ? <Wait><ClientInvoices /></Wait> : denied} />
        <Route path="/bills" element={billRole && can("clientportal.view") ? <Wait><ClientBills /></Wait> : denied} />
        <Route path="/bills/:id" element={billRole && can("clientportal.view") ? <Wait><ClientBillDetail /></Wait> : denied} />
        <Route path="/contracts" element={can("clientportal.contracts.view") ? <Wait><ClientContracts /></Wait> : denied} />
        <Route path="/documents" element={can("clientportal.docs.view") ? <Wait><DocsPage /></Wait> : denied} />
        <Route path="/settings" element={<Wait><ClientSettings /></Wait>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
