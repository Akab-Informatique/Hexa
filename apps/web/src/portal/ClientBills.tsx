import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Paperclip, Plus } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmtDate, money, useL, useLocale } from "../lib/l";
import { billErr, STATUSES, statusLabel } from "../lib/bills";
import { Empty, Tabs, Toolbar } from "../components/kit";
import { PageHeader } from "../components/ui";
import { StatusChip } from "../components/BillParts";

interface Row { id: string; status: string; title: string; vendor: string | null; number: string | null; billDate: string | null; totalCents: number | null; staffMessage: string | null; fileCount: number; createdByName: string | null; submittedAt: string | null }

/** "Factures fournisseurs": the client organization's bills, with search and filters; approvers get an oldest-first "to approve" tab. */
export default function ClientBills() {
  const l = useL();
  const loc = useLocale();
  const nav = useNavigate();
  const { me } = useAuth();
  const approver = me.user?.billRole === "approver";
  const [tab, setTab] = useState<"all" | "todo">(approver ? "todo" : "all");
  const [q, setQ] = useState(""), [status, setStatus] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const todo = approver && tab === "todo";
  const qs = new URLSearchParams();
  if (q.trim()) qs.set("q", q.trim());
  if (todo) { qs.set("status", "submitted,awaiting_second"); qs.set("order", "asc"); } else if (status) qs.set("status", status);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  const list = useQuery({ queryKey: ["portal-bills", qs.toString()], queryFn: () => api<Row[]>(`/api/portal/bills?${qs}`), retry: false });
  const rows = list.data ?? [];
  return (
    <>
      <PageHeader title={l("Factures fournisseurs", "Supplier bills")} subtitle={l("Déposez, approuvez et suivez vos factures fournisseurs", "Deposit, approve and follow your supplier bills")}
        actions={<button className="btn btn-primary" onClick={() => nav("/bills/new")}><Plus size={15} />{l("Nouvelle facture", "New bill")}</button>} />
      {approver && <Tabs value={tab} onChange={setTab} tabs={[{ key: "todo", label: l("À approuver", "To approve") }, { key: "all", label: l("Mes factures", "My bills") }]} />}
      <Toolbar>
        <input className="input min-w-0 flex-1 basis-48" type="search" placeholder={l("Fournisseur, numéro ou titre…", "Vendor, number or title…")} value={q} onChange={(e) => setQ(e.target.value)} />
        {!todo && <select className="input !w-auto min-w-0 max-w-full" value={status} onChange={(e) => setStatus(e.target.value)} aria-label={l("Statut", "Status")}><option value="">{l("Tous les statuts", "All statuses")}</option>{STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s, l)}</option>)}</select>}
        <label className="flex items-center gap-1 text-xs text-muted">{l("Du", "From")}<input className="input !w-auto" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-1 text-xs text-muted">{l("Au", "To")}<input className="input !w-auto" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </Toolbar>
      {list.isError && <p role="alert" className="glass mb-3 p-4 text-sm" style={{ color: "var(--danger)" }}>{billErr(list.error, l)}</p>}
      <div className="glass p-2">
        {!list.isError && rows.length === 0 ? <Empty>{todo ? l("Aucune facture en attente d'approbation.", "No bills waiting for approval.") : l("Aucune facture.", "No bills.")}</Empty> : (
          <ul className="divide-y divide-white/10">
            {rows.map((r) => (
              <li key={r.id}>
                <Link to={`/bills/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg p-3 no-underline hover:bg-white/5">
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="truncate font-medium">{r.title}</div>
                    <div className="truncate text-xs text-muted">{[r.vendor, r.number, r.billDate && fmtDate(r.billDate, loc)].filter(Boolean).join(" · ") || "—"}{r.createdByName ? ` · ${r.createdByName}` : ""}</div>
                    {r.staffMessage && r.status === "to_fix" && <div className="mt-1 break-words text-xs" style={{ color: "var(--danger)" }}>{r.staffMessage}</div>}
                  </div>
                  <span className="flex items-center gap-1 text-xs text-muted">{r.fileCount > 0 && <><Paperclip size={12} />{r.fileCount}</>}</span>
                  <span className="min-w-[5rem] text-right font-medium">{r.totalCents == null ? "—" : money(r.totalCents / 100, loc)}</span>
                  <StatusChip status={r.status} />
                </Link>
              </li>))}
          </ul>)}
      </div>
    </>
  );
}
