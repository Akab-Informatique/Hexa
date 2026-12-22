import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api } from "../../lib/api";
import { decimal, money, useL, useLocale } from "../../lib/l";
import { Empty } from "../../components/kit";
import { PageHeader } from "../../components/ui";

interface Cell { hours: number; amount: number }
interface Report { weeks: { start: string; end: string; label: string }[]; rows: { clientId: string; clientName: string; cells: Cell[]; total: Cell }[]; totals: Cell[]; grandTotal: Cell }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDaysLocal = (s: string, n: number) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const mondayOf = (s: string) => addDaysLocal(s, -((new Date(`${s}T12:00:00`).getDay() + 6) % 7));

/** Weekly billing (admins): what was billed per client per week (invoices sent or paid, amounts before taxes). */
export default function WeeklyBilledPage() {
  const l = useL();
  const loc = useLocale();
  const today = iso(new Date());
  const [preset, setPreset] = useState(8);
  const [from, setFrom] = useState(addDaysLocal(mondayOf(today), -7 * 7));
  const [to, setTo] = useState(today);
  const [metric, setMetric] = useState<"amount" | "hours">("amount");
  const pick = (n: number) => { setPreset(n); setFrom(addDaysLocal(mondayOf(today), -7 * (n - 1))); setTo(today); };
  const qs = `from=${from}&to=${to}`;
  const q = useQuery({ queryKey: ["weekly-billed", from, to], queryFn: () => api<Report>(`/api/reports/weekly-billed?${qs}`) });
  const r = q.data;
  const show = (c: Cell) => (metric === "hours" ? (c.hours ? decimal(c.hours, loc) : "") : (c.amount ? money(c.amount, loc) : ""));
  const showTotal = (c: Cell) => (metric === "hours" ? decimal(c.hours, loc) : money(c.amount, loc));
  return (
    <>
      <PageHeader title={l("Facturation hebdomadaire", "Weekly billing")} subtitle={l("Factures envoyées ou payées, avant taxes, par semaine d'émission (lundi au dimanche)", "Sent or paid invoices, before taxes, by issue week (Monday to Sunday)")}
        actions={<a className="btn" href={`/api/reports/weekly-billed?${qs}&format=csv&metric=${metric}`}><Download size={15} />CSV</a>} />
      <div className="glass-flat mb-4 flex flex-wrap items-end gap-3 p-3">
        <div className="flex gap-1">{[4, 8, 13].map((n) => <button key={n} className={`btn ${preset === n ? "btn-primary" : ""}`} onClick={() => pick(n)}>{n} {l("semaines", "weeks")}</button>)}</div>
        <label><span className="label">{l("Du", "From")}</span><input className="input" type="date" value={from} onChange={(e) => { setPreset(0); setFrom(e.target.value); }} /></label>
        <label><span className="label">{l("Au", "To")}</span><input className="input" type="date" value={to} onChange={(e) => { setPreset(0); setTo(e.target.value); }} /></label>
        <div className="flex gap-1"><button className={`btn ${metric === "amount" ? "btn-primary" : ""}`} onClick={() => setMetric("amount")}>{l("Montant", "Amount")}</button><button className={`btn ${metric === "hours" ? "btn-primary" : ""}`} onClick={() => setMetric("hours")}>{l("Heures", "Hours")}</button></div>
      </div>
      {q.isError && <p role="alert" className="text-sm text-danger">{l("Rapport indisponible (période invalide ou droit manquant).", "Report unavailable (invalid period or missing right).")}</p>}
      {r && (r.rows.length === 0 ? <Empty>{l("Rien de facturé sur cette période.", "Nothing billed in this period.")}</Empty> : (
        <div className="glass overflow-x-auto p-2"><table className="grid nowrap tight sticky-first !text-[13px]">
          <thead><tr><th>Client</th>{r.weeks.map((w) => <th key={w.start} className="text-right" title={`${l(w.label, `Wk of ${w.start}`)} (${w.start} → ${w.end})`}>{new Date(`${w.start}T12:00:00`).toLocaleDateString(loc, { day: "numeric", month: "short" })}</th>)}<th className="text-right">Total</th></tr></thead>
          <tbody>{r.rows.map((x) => <tr key={x.clientId}><td><span className="block max-w-[130px] truncate 2xl:max-w-[320px]" title={x.clientName}>{x.clientName}</span></td>{x.cells.map((c, i) => <td key={i} className="text-right">{show(c)}</td>)}<td className="text-right font-semibold">{showTotal(x.total)}</td></tr>)}</tbody>
          <tfoot><tr className="font-semibold"><td>Total</td>{r.totals.map((c, i) => <td key={i} className="text-right">{showTotal(c)}</td>)}<td className="text-right">{showTotal(r.grandTotal)}</td></tr></tfoot>
        </table></div>))}
    </>
  );
}
