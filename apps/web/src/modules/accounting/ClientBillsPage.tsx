import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, Paperclip, RefreshCw } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, useL, useLocale } from "../../lib/l";
import { billErr } from "../../lib/bills";
import { Chip, Empty } from "../../components/kit";
import { PageHeader } from "../../components/ui";
import { StatusChip } from "../../components/BillParts";

interface Bill { id: string; status: string; title: string; vendor: string | null; number: string | null; billDate: string | null; totalCents: number | null; approvedAt: string | null; staffMessage: string | null; spStatus: string; spAttempts: number; spError: string | null; fileCount: number; approverName: string | null; secondApproverName: string | null }
interface Group { clientId: string; clientName: string; bills: Bill[] }

export const SpBadge = ({ status, error }: { status: string; error?: string | null }) => {
  const l = useL();
  if (status === "none") return null;
  const label = status === "done" ? l("SharePoint : déposé", "SharePoint: filed") : status === "pending" ? l("SharePoint : en attente", "SharePoint: waiting") : l("SharePoint : erreur", "SharePoint: error");
  return <span title={error ?? undefined}><Chip tone={status === "done" ? "ok" : status === "pending" ? "warn" : "danger"}>{label}</Chip></span>;
};

/** Staff inbox: approved client bills grouped by client, the oldest approval first. */
export default function ClientBillsPage() {
  const l = useL();
  const loc = useLocale();
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can("accounting.clientbills.manage");
  const q = useQuery({ queryKey: ["staff-client-bills"], queryFn: () => api<Group[]>("/api/accounting/client-bills"), refetchInterval: 60_000 });
  const [err, setErr] = useState("");
  const retry = useMutation({
    mutationFn: (id: string) => api(`/api/accounting/client-bills/${id}/sharepoint/retry`, { body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["staff-client-bills"] }), onError: (e) => setErr(billErr(e, l)),
  });
  const groups = q.data ?? [];
  return (
    <>
      <PageHeader title={l("Factures reçues des clients", "Bills received from clients")} subtitle={l("Factures approuvées par vos clients, les plus anciennes d'abord", "Bills approved by your clients, oldest first")} />
      {err && <p role="alert" className="mb-3 text-sm" style={{ color: "var(--danger)" }}>{err}</p>}
      {q.isSuccess && groups.length === 0 && <div className="glass"><Empty>{l("Aucune facture à traiter.", "No bills to process.")}</Empty></div>}
      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g.clientId} className="glass p-2">
            <h2 className="p-2 font-semibold">{g.clientName} <span className="text-xs font-normal text-muted">({g.bills.length})</span></h2>
            <ul className="divide-y divide-white/10">
              {g.bills.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-2">
                  <Link to={`/accounting/client-bills/${b.id}`} className="min-w-0 flex-1 basis-56 no-underline">
                    <div className="truncate font-medium">{b.title}</div>
                    <div className="truncate text-xs text-muted">{[b.vendor, b.number, b.billDate && fmtDate(b.billDate, loc)].filter(Boolean).join(" · ") || "—"}</div>
                    <div className="truncate text-xs text-muted">{l("Approuvée par", "Approved by")} {b.approverName ?? l("approbation automatique", "automatic approval")}{b.secondApproverName ? ` + ${b.secondApproverName}` : ""}{b.approvedAt ? ` · ${fmtDate(b.approvedAt, loc)}` : ""}</div>
                    {b.status === "to_fix" && b.staffMessage && <div className="mt-1 break-words text-xs" style={{ color: "var(--danger)" }}>{b.staffMessage}</div>}
                  </Link>
                  {b.fileCount > 0 && <span className="flex items-center gap-1 text-xs text-muted"><Paperclip size={12} />{b.fileCount}</span>}
                  <span className="min-w-[5rem] text-right font-medium">{b.totalCents == null ? "—" : money(b.totalCents / 100, loc)}</span>
                  <StatusChip status={b.status} />
                  <SpBadge status={b.spStatus} error={b.spError} />
                  {b.spStatus === "error" && <AlertTriangle size={14} style={{ color: "var(--danger)" }} aria-hidden />}
                  {manage && (b.spStatus === "error" || b.spStatus === "pending") && <button className="btn !py-1 text-xs" disabled={retry.isPending} onClick={() => { setErr(""); retry.mutate(b.id); }}><RefreshCw size={12} />{l("Réessayer", "Retry")}</button>}
                </li>))}
            </ul>
          </section>))}
      </div>
    </>
  );
}
