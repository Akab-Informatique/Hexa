import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, Plus, Search } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, useL, useLocale } from "../../lib/l";
import { Chip, Empty, Toolbar, useClients } from "../../components/kit";
import { CreditNoteDialog, creditLabel, creditTone, qbErrorText } from "./CreditNoteDialog";

interface Row { id: string; number: string; clientId: string; clientName: string; invoiceId: string | null; invoiceNumber: string | null; status: string; issueDate: string; reason: string; total: number; emailedAt: string | null; quickbooksId: string | null; quickbooksError: string }

/** Credit notes list; the opened note can come from `?creditOpen=<id>`. */
export function CreditNotesPanel() {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const clients = useClients();
  const [sp, setSp] = useSearchParams();
  const [status, setStatus] = useState("");
  const [client, setClient] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | "new" | null>(null);
  const manage = can("accounting.invoices.manage");
  const qb = useQuery({ queryKey: ["qb-status"], queryFn: () => api<{ connected: boolean }>("/api/accounting/quickbooks/status"), enabled: manage });
  const qs = `status=${status}&client=${client}&q=${encodeURIComponent(q)}`;
  const list = useQuery({ queryKey: ["credit-notes", qs], queryFn: () => api<Row[]>(`/api/accounting/credit-notes?${qs}`) });
  useEffect(() => { const o = sp.get("creditOpen"); if (o) { setOpen(o); const n = new URLSearchParams(sp); n.delete("creditOpen"); setSp(n, { replace: true }); } }); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = list.data ?? [];
  const tabs: [string, string][] = [["", l("Toutes", "All")], ["draft", l("Brouillons", "Drafts")], ["issued", l("Émises", "Issued")], ["void", l("Annulées", "Void")]];
  return (
    <>
      <Toolbar>
        <div className="relative min-w-[200px] flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" /><input className="input !pl-9" placeholder={l("# note de crédit…", "Credit note #…")} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="status">{tabs.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
        <select className="input !w-auto" value={client} onChange={(e) => setClient(e.target.value)} aria-label="client"><option value="">{l("Tous les clients", "All clients")}</option>{clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {can("accounting.invoices.edit", "accounting.invoices.manage") && <button className="btn btn-primary" onClick={() => setOpen("new")}><Plus size={16} />{l("Nouvelle note de crédit", "New credit note")}</button>}
      </Toolbar>
      <div className="glass overflow-x-auto p-2">
        {rows.length === 0 ? <Empty>{l("Aucune note de crédit pour ce filtre.", "No credit notes for this filter.")}</Empty> : (
          <table className="grid"><thead><tr><th>#</th><th>Client</th><th>{l("Facture", "Invoice")}</th><th>{l("Date", "Date")}</th><th>Total</th><th>{l("Statut", "Status")}</th><th>QB</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}><td className="font-medium">{r.number}</td><td>{r.clientName}</td><td className="text-muted">{r.invoiceNumber ?? "—"}</td><td className="text-muted">{fmtDate(r.issueDate, loc)}</td><td>{money(r.total, loc)}</td>
                <td><Chip tone={creditTone(r.status)}>{creditLabel(r.status, l)}</Chip></td>
                <td>{qb.data?.connected && (r.quickbooksError ? <span title={qbErrorText(r.quickbooksError, l)} style={{ color: "var(--warn)" }}>⚠</span> : r.quickbooksId ? <span style={{ color: "var(--ok)" }}>✓</span> : null)}</td>
                <td title={r.emailedAt ? l("Envoyée par courriel", "Emailed") : l("Pas envoyée par courriel", "Not emailed")}><Mail size={14} color={r.emailedAt ? "var(--ok)" : undefined} className={r.emailedAt ? "" : "opacity-30"} /></td></tr>))}</tbody></table>)}
      </div>
      {open && <CreditNoteDialog id={open === "new" ? null : open} onClose={() => setOpen(null)} onChanged={async () => { await qc.invalidateQueries({ queryKey: ["credit-notes"] }); await qc.invalidateQueries({ queryKey: ["credit-note"] }); await qc.invalidateQueries({ queryKey: ["invoices"] }); await qc.invalidateQueries({ queryKey: ["invoice"] }); }} />}
    </>
  );
}
