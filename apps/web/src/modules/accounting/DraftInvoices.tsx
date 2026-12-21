import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, useL, useLocale } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { InvoiceDialog } from "./InvoiceDialog";

interface Draft { id: string; number: string; clientName: string; issueDate: string; total: number }

/**
 * Draft invoices waiting in « À facturer »: open one to edit it, or delete it (the work comes back to the list below, a confirmation
 * is asked, the number is not reused). A sent invoice is never listed here: it is cancelled with a credit note.
 */
export function DraftInvoices({ onChanged }: { onChanged: () => Promise<unknown> }) {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["invoices", "drafts-to-invoice"], queryFn: () => api<Draft[]>("/api/accounting/invoices?status=draft"), enabled: can("accounting.invoices.edit", "accounting.invoices.manage") });
  const rows = q.data ?? [];
  if (!rows.length && !error) return null;
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["invoices"] }); await onChanged(); };
  const del = async (d: Draft) => {
    if (!window.confirm(l(`Supprimer définitivement le brouillon ${d.number} ? Le temps facturé redevient « À facturer ». Le numéro ne sera pas réutilisé.`, `Permanently delete draft ${d.number}? The billed time goes back to “To invoice”. The number is not reused.`))) return;
    try { setError(""); await api(`/api/accounting/invoices/${d.id}`, { method: "DELETE" }); await refresh(); } catch (e) { setError(errMsg(e)); }
  };
  return (
    <section className="glass mb-3 p-3" aria-label={l("Brouillons de factures", "Draft invoices")}>
      <h3 className="mb-2 text-sm font-semibold">{l("Brouillons de factures", "Draft invoices")} ({rows.length})</h3>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
      <ul className="divide-y divide-white/10 text-sm">
        {rows.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2 py-1.5">
            <button type="button" className="min-w-0 flex-1 text-left hover:underline" onClick={() => setOpen(d.id)}><b>{d.number}</b> · {d.clientName} <span className="text-muted">· {fmtDate(d.issueDate, loc)}</span></button>
            <span className="font-medium">{money(d.total, loc)}</span>
            {can("accounting.invoices.manage") && <button type="button" className="btn btn-danger !p-1.5" aria-label={l("Supprimer le brouillon", "Delete the draft")} title={l("Supprimer le brouillon", "Delete the draft")} onClick={() => void del(d)}><Trash2 size={14} /></button>}
          </li>))}
      </ul>
      {open && <InvoiceDialog id={open} onClose={() => setOpen(null)} onStatement={() => setOpen(null)} onChanged={refresh} />}
    </section>
  );
}
