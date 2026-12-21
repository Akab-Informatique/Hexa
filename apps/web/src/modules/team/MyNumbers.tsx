import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";

interface Mine {
  tasksTodo: number; tasksOverdue: number; tasksDueThisWeek: number;
  minutesToday: number; minutesWeek: number; minutesMonth: number; billableMinutesMonth: number; itemsToApprove: number;
}

/** 90 min -> "1 h 30", 0 -> "0 h". */
const hours = (m: number) => `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}` : ""}`;

const Stat = ({ n, label, tone }: { n: ReactNode; label: string; tone?: string }) => (
  <div className="min-w-0"><div className="text-2xl font-semibold" style={{ color: tone, fontVariantNumeric: "tabular-nums" }}>{n}</div><div className="text-xs text-muted">{label}</div></div>
);

/** "Pour moi": the signed-in person's own numbers, on top of the dashboard. Team views stay below, for administrators. */
export default function MyNumbers() {
  const l = useL();
  const q = useQuery({ queryKey: ["my-numbers"], queryFn: () => api<Mine>("/api/team/my-numbers"), staleTime: 30_000, refetchInterval: 120_000 });
  const d = q.data;
  return (
    <section className="mb-6" aria-label={l("Pour moi", "For me")}>
      <h2 className="mb-3 text-lg font-semibold">{l("Pour moi", "For me")}</h2>
      {q.isError ? <p role="alert" className="glass p-4 text-sm text-danger">{l("Impossible de charger vos chiffres. Rechargez la page.", "Could not load your numbers. Reload the page.")}</p> : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="glass p-5">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-muted">{l("Mes tâches", "My tasks")}</h3><Link to="/tasks?assignee=me" className="text-xs no-underline">→</Link></div>
            <div className="grid grid-cols-3 gap-3">
              <Stat n={d ? d.tasksTodo : "…"} label={l("À faire", "To do")} />
              <Stat n={d ? d.tasksOverdue : "…"} label={l("En retard", "Overdue")} tone={d && d.tasksOverdue > 0 ? "var(--danger)" : undefined} />
              <Stat n={d ? d.tasksDueThisWeek : "…"} label={l("Échéance cette semaine", "Due this week")} />
            </div>
          </div>
          <div className="glass p-5">
            <div className="mb-3"><h3 className="text-sm font-semibold text-muted">{l("Mes heures saisies", "My hours logged")}</h3></div>
            <div className="grid grid-cols-3 gap-3">
              <Stat n={d ? hours(d.minutesToday) : "…"} label={l("Aujourd'hui", "Today")} />
              <Stat n={d ? hours(d.minutesWeek) : "…"} label={l("Cette semaine", "This week")} />
              <Stat n={d ? hours(d.minutesMonth) : "…"} label={l("Ce mois-ci", "This month")} />
            </div>
          </div>
          <div className="glass p-5">
            <div className="mb-3"><h3 className="text-sm font-semibold text-muted">{l("Facturation de mon temps", "Billing of my time")}</h3></div>
            <div className="grid grid-cols-2 gap-3">
              <Stat n={d ? hours(d.billableMinutesMonth) : "…"} label={l("Heures facturables (mois)", "Billable hours (month)")} />
              <Stat n={d ? d.itemsToApprove : "…"} label={l("Éléments à approuver", "Items to approve")} />
            </div>
          </div>
        </div>)}
    </section>
  );
}
