import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { qbErrorText } from "./CreditNoteDialog";

export interface SyncResult {
  id: string; kind: "invoice" | "credit_note"; number: string; status: "synced" | "error" | "pending" | "off";
  quickbooksId?: string; quickbooksNumber?: string; totalDiff?: { quickbooks: number; portal: number };
  code?: string; message?: { fr: string; en: string }; detail?: string;
}
export interface Summary { synced: number; error: number; pending: number; off: number }
/** What a row already knows about QuickBooks (stored on the invoice). */
export interface QbStored { id: string; number: string; quickbooksId?: string | null; quickbooksError?: string | null }

/** Shared by the Invoiced tab and the invoice list: runs the batch check and keeps the fresh result per document. */
export function useQbSync(kind: "invoice" | "credit_note" = "invoice") {
  const l = useL();
  const { can } = useAuth();
  const [results, setResults] = useState<Record<string, SyncResult>>({});
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const status = useQuery({ queryKey: ["qb-status"], queryFn: () => api<{ connected: boolean }>("/api/accounting/quickbooks/status") });
  const run = async (ids: string[], resend = false) => {
    if (!ids.length || busy) return;
    setBusy(true); setError("");
    try {
      const r = await api<{ results: SyncResult[]; summary: Summary }>("/api/accounting/quickbooks/sync-invoices", { body: { kind, invoiceIds: ids.slice(0, 200), resend } });
      setResults((cur) => ({ ...cur, ...Object.fromEntries(r.results.map((x) => [x.id, x])) }));
      setSummary(resend ? null : r.summary);
      return r;
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const summaryText = summary ? l(`${summary.synced} reçue(s), ${summary.error} en erreur, ${summary.pending} en attente${summary.off ? `, ${summary.off} hors synchro` : ""}`, `${summary.synced} received, ${summary.error} in error, ${summary.pending} pending${summary.off ? `, ${summary.off} not synced` : ""}`) : "";
  return { results, busy, summaryText, error, run, connected: status.data?.connected ?? true, canSync: can("accounting.invoices.manage") };
}
type Sync = ReturnType<typeof useQbSync>;

/** The "Sync with QuickBooks" button and its summary line. */
export function QbSyncButton({ sync, ids }: { sync: Sync; ids: string[] }) {
  const l = useL();
  if (!sync.canSync) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn" disabled={sync.busy || !ids.length} onClick={() => void sync.run(ids)} title={l("Vérifie que QuickBooks a bien reçu les factures affichées", "Checks that QuickBooks received the listed invoices")}>
        <RefreshCw size={14} className={sync.busy ? "animate-spin" : ""} /> {sync.busy ? l("Synchronisation…", "Syncing…") : l("Synchroniser avec QuickBooks", "Sync with QuickBooks")}
      </button>
      {sync.summaryText && <span role="status" className="text-xs text-muted">{sync.summaryText}</span>}
      {sync.error && <span role="alert" className="text-xs text-danger">{sync.error}</span>}
    </span>
  );
}

/** Compact badge (click = full text). Green = in QuickBooks, red = error, grey = waiting / not connected. */
export function QbBadge({ row, sync, compact = false }: { row: QbStored; sync: Sync; compact?: boolean }) {
  const l = useL();
  const [open, setOpen] = useState(false);
  const r = sync.results[row.id];
  const stored = row.quickbooksError ?? "";
  const warnOnly = /^(total|tax)_mismatch/.test(stored);
  let tone: "ok" | "warn" | "danger" | "off" = "off", short = "", full = "";
  if (r?.status === "off" || (!r && !sync.connected)) { short = l("Non connecté", "Not connected"); full = l("QuickBooks non connecté (ou synchro désactivée).", "QuickBooks is not connected (or sync is off)."); }
  else if (r?.status === "synced" || (!r && row.quickbooksId && (!stored || warnOnly))) {
    const num = r?.quickbooksNumber ?? row.number;
    const warn = r?.code ? true : warnOnly;
    tone = warn ? "warn" : "ok";
    short = `${warn ? "⚠" : "✓"} ${compact ? "" : l("Dans QuickBooks ", "In QuickBooks ")}n° ${num}`.replace("  ", " ");
    full = `${l("Dans QuickBooks", "In QuickBooks")} n° ${num} (id ${r?.quickbooksId ?? row.quickbooksId})`;
    if (r?.totalDiff) full += ` — ${l("écart de total", "total differs")} : QuickBooks ${r.totalDiff.quickbooks.toFixed(2)} $ / ${l("portail", "portal")} ${r.totalDiff.portal.toFixed(2)} $`;
    else if (warnOnly) full += ` — ${qbErrorText(stored, l)}`;
  } else if (r?.status === "error" || stored) {
    tone = "danger";
    short = compact ? "⚠" : `⚠ ${l("Erreur", "Error")}`;
    full = r?.message ? `${l(r.message.fr, r.message.en)}${r.detail ? ` (${r.detail})` : ""}` : qbErrorText(stored, l);
  } else if (r?.status === "pending") { short = l("En attente", "Pending"); full = l("En attente d'envoi (brouillon ou pas encore envoyée).", "Waiting to be sent (draft or not sent yet)."); }
  else { short = l("En attente", "Pending"); full = l("Pas encore dans QuickBooks : l'envoi se fait à l'envoi de la facture ou par la synchro.", "Not in QuickBooks yet: it is sent with the invoice or by the sync."); }
  const color = tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--warn)" : tone === "danger" ? "var(--danger)" : "var(--muted)";
  return (
    <span className="inline-flex flex-wrap items-center gap-1 align-middle">
      <button type="button" className="chip whitespace-nowrap" style={{ color }} title={full} aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>{short}</button>
      {tone === "danger" && sync.canSync && sync.connected && <button type="button" className="btn !px-1.5 !py-0.5 text-xs" disabled={sync.busy} onClick={(e) => { e.stopPropagation(); void sync.run([row.id], true); }}>{l("Réessayer", "Retry")}</button>}
      {open && <span className="block w-full whitespace-normal text-xs" style={{ color }} role="status">{full}</span>}
    </span>
  );
}
