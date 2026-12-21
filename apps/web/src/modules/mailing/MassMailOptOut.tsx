import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useL, useLocale } from "../../lib/l";
import { errMsg } from "../../components/kit";

/** Client page: whether the client unsubscribed from mass emails (invoices are never affected). Only holders of the mass-mail right can turn it back on. */
export default function MassMailOptOut({ clientId }: { clientId: string }) {
  const l = useL();
  const locale = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["mass-opt-out", clientId], queryFn: () => api<{ optedOut: boolean; at: string | null; source: string | null }>(`/api/mass-mailings/opt-out/${clientId}`) });
  if (!q.data) return null;
  const set = async (optedOut: boolean) => { setError(""); try { await api(`/api/mass-mailings/opt-out/${clientId}`, { method: "PUT", body: { optedOut } }); await qc.invalidateQueries({ queryKey: ["mass-opt-out", clientId] }); } catch (e) { setError(errMsg(e)); } };
  const mayChange = can("mailing.mass.send");
  return (
    <div className="glass mt-4 flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <div>
        <div className="font-medium">{l("Courriels d'information (envois à plusieurs clients)", "Information emails (sent to many clients)")}</div>
        <div className="text-muted">{q.data.optedOut
          ? l(`Désabonné le ${new Date(q.data.at ?? "").toLocaleDateString(locale)}${q.data.source === "link" ? " (par le client)" : " (par le personnel)"}. Les factures sont toujours envoyées.`, `Unsubscribed on ${new Date(q.data.at ?? "").toLocaleDateString(locale)}${q.data.source === "link" ? " (by the client)" : " (by staff)"}. Invoices are still sent.`)
          : l("Abonné", "Subscribed")}</div>
        {error && <div role="alert" className="text-danger">{error}</div>}
      </div>
      {mayChange && <button className="btn" onClick={() => void set(!q.data!.optedOut)}>{q.data.optedOut ? l("Réabonner", "Resubscribe") : l("Désabonner", "Unsubscribe")}</button>}
    </div>
  );
}
