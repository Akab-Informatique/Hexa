import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowLeft, Download } from "lucide-react";
import { api } from "../../lib/api";
import { decimal, useL, useLocale } from "../../lib/l";
import { Empty } from "../../components/kit";
import { PageHeader } from "../../components/ui";

interface Hours { total: number; billable: number; invoiced: number; unbilled: number }
interface ClientRow extends Hours { clientId: string; clientName: string }
interface TaskRow extends Hours { taskId: string | null; number: number | null; title: string; taskType: string }
type SortKey = "clientName" | "total" | "billable" | "invoiced" | "unbilled";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDaysLocal = (s: string, n: number) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const mondayOf = (s: string) => addDaysLocal(s, -((new Date(`${s}T12:00:00`).getDay() + 6) % 7));
const range = (p: string, today: string): [string, string] => {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  if (p === "week") { const mo = mondayOf(today); return [mo, addDaysLocal(mo, 6)]; }
  if (p === "month") return [`${y}-${String(m).padStart(2, "0")}-01`, iso(new Date(y, m, 0))];
  return [`${y}-01-01`, `${y}-12-31`];
};

/** Time per client (admins): total, billable, invoiced (billable hours on a sent or paid invoice) and not invoiced hours over a period. Click a client for its tasks. */
export default function ClientTimePage() {
  const l = useL();
  const loc = useLocale();
  const h = (n: number) => decimal(n, loc);
  const today = iso(new Date());
  const [preset, setPreset] = useState("week");
  const [[from, to], setRange] = useState<[string, string]>(range("week", today));
  const [type, setType] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "total", dir: "desc" });
  const [client, setClient] = useState<{ id: string; name: string } | null>(null);
  const pick = (p: string) => { setPreset(p); setRange(range(p, today)); };
  const qs = `from=${from}&to=${to}&type=${type}${client ? `&client=${client.id}` : ""}`;
  const q = useQuery({ queryKey: ["client-time", from, to, type, client?.id ?? ""], queryFn: () => api<{ rows: (ClientRow | TaskRow)[]; totals: Hours }>(`/api/reports/client-time?${qs}`), enabled: !!from && !!to && to >= from });
  const rows = q.data?.rows ?? [];
  const cols: [keyof Hours, string][] = [["total", l("Totales", "Total")], ["billable", l("Facturables", "Billable")], ["invoiced", l("Facturées", "Invoiced")], ["unbilled", l("Non facturées", "Not invoiced")]];
  const sorted = client ? (rows as TaskRow[]) : [...(rows as ClientRow[])].sort((a, b) => (sort.key === "clientName" ? a.clientName.localeCompare(b.clientName, "fr") : a[sort.key] - b[sort.key]) * (sort.dir === "asc" ? 1 : -1));
  const toggle = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "clientName" ? "asc" : "desc" }));
  const arrow = (key: SortKey) => (!client && sort.key === key ? (sort.dir === "asc" ? <ArrowUp size={12} className="inline" /> : <ArrowDown size={12} className="inline" />) : null);
  const label = (r: ClientRow | TaskRow) => ("clientName" in r ? r.clientName : `${r.number != null ? `#${r.number} ` : ""}${r.title || l("Sans tâche", "No task")}`);
  const T = q.data?.totals;
  return (
    <>
      <PageHeader title={client ? client.name : l("Temps par client", "Time per client")}
        subtitle={client ? l("Heures par tâche, pour la même période et le même filtre", "Hours per task, same period and filter") : l("Heures facturées = heures facturables sur une facture envoyée ou payée", "Invoiced hours = billable hours on a sent or paid invoice")}
        actions={<><a className="btn" href={`/api/reports/client-time?${qs}&format=csv`}><Download size={15} />CSV</a>{client && <button className="btn" onClick={() => setClient(null)}><ArrowLeft size={15} />{l("Tous les clients", "All clients")}</button>}</>} />
      <div className="glass-flat mb-4 flex flex-wrap items-end gap-3 p-3">
        <div className="flex flex-wrap gap-1">{([["week", l("Semaine", "Week")], ["month", l("Mois", "Month")], ["year", l("Année", "Year")]] as const).map(([k, t]) => <button key={k} className={`btn ${preset === k ? "btn-primary" : ""}`} onClick={() => pick(k)}>{t}</button>)}</div>
        <label><span className="label">{l("Du", "From")}</span><input className="input" type="date" value={from} onChange={(e) => { setPreset("custom"); setRange([e.target.value, to]); }} /></label>
        <label><span className="label">{l("Au", "To")}</span><input className="input" type="date" value={to} onChange={(e) => { setPreset("custom"); setRange([from, e.target.value]); }} /></label>
        <label><span className="label">{l("Type de tâche", "Task type")}</span>
          <select className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="all">{l("Tous", "All")}</option><option value="standard">Standard</option><option value="impot">{l("Impôt", "Tax")}</option></select></label>
      </div>
      {q.isError && <p role="alert" className="text-sm text-danger">{l("Rapport indisponible (période invalide, 400 jours maximum, ou droit manquant).", "Report unavailable (invalid period, 400 days maximum, or missing right).")}</p>}
      {q.data && (sorted.length === 0 ? <Empty>{l("Aucun temps sur cette période.", "No time in this period.")}</Empty> : (<>
        <div className="glass hidden overflow-x-auto p-2 sm:block"><table className="grid">
          <thead><tr>
            <th><button className="font-semibold" onClick={() => !client && toggle("clientName")}>{client ? l("Tâche", "Task") : "Client"} {arrow("clientName")}</button></th>
            {cols.map(([k, t]) => <th key={k} className="text-right"><button className="font-semibold" onClick={() => !client && toggle(k)}>{t} {arrow(k)}</button></th>)}
          </tr></thead>
          <tbody>{sorted.map((r) => <tr key={"clientId" in r ? r.clientId : (r.taskId ?? "none")} className={"clientId" in r ? "cursor-pointer" : ""} onClick={() => "clientId" in r && setClient({ id: r.clientId, name: r.clientName })}>
            <td>{"clientId" in r ? <button className="text-left underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); setClient({ id: r.clientId, name: r.clientName }); }}>{label(r)}</button> : <>{label(r)} {r.taskType === "impot" && <span className="text-xs opacity-60">{l("Impôt", "Tax")}</span>}</>}</td>
            {cols.map(([k]) => <td key={k} className="text-right">{h(r[k])}</td>)}</tr>)}</tbody>
          {T && <tfoot><tr className="font-semibold"><td>Total</td>{cols.map(([k]) => <td key={k} className="text-right">{h(T[k])}</td>)}</tr></tfoot>}
        </table></div>
        <div className="space-y-2 sm:hidden">
          {sorted.map((r) => <button key={"clientId" in r ? r.clientId : (r.taskId ?? "none")} className="glass-flat block w-full p-3 text-left" disabled={!("clientId" in r)} onClick={() => "clientId" in r && setClient({ id: r.clientId, name: r.clientName })}>
            <div className="break-words font-semibold">{label(r)}</div>
            <div className="mt-1 grid grid-cols-2 gap-x-3 text-sm">{cols.map(([k, t]) => <span key={k} className="flex justify-between"><span className="opacity-70">{t}</span><span>{h(r[k])}</span></span>)}</div>
          </button>)}
          {T && <div className="glass-flat p-3 text-sm font-semibold"><div>Total</div><div className="grid grid-cols-2 gap-x-3">{cols.map(([k, t]) => <span key={k} className="flex justify-between"><span>{t}</span><span>{h(T[k])}</span></span>)}</div></div>}
        </div>
      </>))}
    </>
  );
}
