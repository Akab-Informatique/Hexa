import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { useL } from "../lib/l";

export interface QbParityStatus {
  taxCodeId: string | null; defaultItemId: string | null; adminFeeItemId?: string | null; timeItemId?: string | null; taxT1ItemId?: string | null; taxT2ItemId?: string | null; exemptTaxCodeId: string | null; taxAuto: boolean; pushAt: "send" | "creation";
  sync: { customers: boolean; invoices: boolean; creditMemos: boolean; payments: boolean }; items: number; itemsSyncedAt: string | null;
}
interface ItemsRes { items: { id: string; name: string; type: string; sku: string }[]; services: { id: string; name: string; kind: string; active: boolean; itemId: string | null }[] }
interface CodesRes { rows: { Id: string; Name: string; Active?: boolean }[]; detected: { taxable: string | null; exempt: string | null } }

/** QuickBooks settings that match the reference portal: items per service, tax codes, what is synced, when invoices go out. */
export function QuickBooksParity({ s, run }: { s: QbParityStatus; run: (fn: () => Promise<string>) => Promise<void> }) {
  const l = useL();
  const [open, setOpen] = useState(false);
  const items = useQuery({ queryKey: ["qb-items"], queryFn: () => api<ItemsRes>("/api/accounting/quickbooks/items"), enabled: open });
  const codes = useQuery({ queryKey: ["qb-codes"], queryFn: () => api<CodesRes>("/api/accounting/quickbooks/tax-codes"), enabled: open });
  const save = (body: Record<string, unknown>) => run(async () => { await api("/api/accounting/quickbooks/settings", { method: "PUT", body }); return l("Réglage enregistré.", "Setting saved."); });
  const list = items.data?.items ?? [];
  const nameOf = (id: string | null) => (id ? list.find((i) => i.id === id)?.name ?? `#${id}` : "");
  const Pick = ({ value, onChange, empty }: { value: string; onChange: (v: string) => void; empty: string }) => (
    <select className="input !py-1 text-xs" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {value && !list.some((i) => i.id === value) && <option value={value}>#{value}</option>}
      {list.map((i) => <option key={i.id} value={i.id}>{i.name}{i.sku ? ` (${i.sku})` : ""}</option>)}
    </select>
  );
  const Tog = ({ k, fr, en }: { k: keyof QbParityStatus["sync"]; fr: string; en: string }) => (
    <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={s.sync[k]} onChange={(e) => void save({ sync: { [k]: e.target.checked } })} />{l(fr, en)}</label>
  );
  return (
    <section>
      <h3 className="mb-2 font-semibold">{l("Synchronisation, articles et taxes", "Sync, items and taxes")}</h3>
      <div className="mb-3 flex flex-wrap items-center gap-4">
        <Tog k="customers" fr="Clients" en="Customers" /><Tog k="invoices" fr="Factures" en="Invoices" /><Tog k="creditMemos" fr="Notes de crédit" en="Credit memos" /><Tog k="payments" fr="Paiements (envoi et reprise)" en="Payments (push and pull)" />
      </div>
      <label className="mb-3 flex flex-wrap items-center gap-2 text-xs">{l("Envoyer les factures à QuickBooks", "Send invoices to QuickBooks")}
        <select className="input !py-1 text-xs" value={s.pushAt} onChange={(e) => void save({ pushAt: e.target.value })}>
          <option value="send">{l("à l'envoi au client (défaut)", "when sent to the client (default)")}</option>
          <option value="creation">{l("dès la création (brouillon inclus, mis à jour à l'envoi)", "at creation (drafts too, updated when sent)")}</option>
        </select>
      </label>
      {!open ? <button className="btn" onClick={() => setOpen(true)}>{l("Articles et codes de taxe…", "Items and tax codes…")}</button> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn" onClick={() => void run(async () => { const r = await api<{ count: number }>("/api/accounting/quickbooks/items/sync", { body: {} }); await items.refetch(); return l(`${r.count} article(s) lu(s) dans QuickBooks.`, `${r.count} item(s) read from QuickBooks.`); })}><RefreshCw size={14} />{l("Synchroniser les articles", "Sync items")}</button>
            <span className="text-xs text-muted">{s.items} {l("article(s) en copie", "item(s) cached")}</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-xs">{l("Article par défaut (heures et lignes sans service)", "Default item (time and unmapped lines)")}
              <Pick value={s.defaultItemId ?? ""} empty={l("« Services » (créé automatiquement)", "\"Services\" (made automatically)")} onChange={(v) => void save({ defaultItemId: v })} /></label>
            <label className="text-xs">{l("Article des frais d'administration", "Administration fee item")}
              <Pick value={s.adminFeeItemId ?? ""} empty={l("Article par défaut", "Default item")} onChange={(v) => void save({ adminFeeItemId: v })} /></label>
            <label className="text-xs">{l("Article pour le temps facturé", "Item for billed time")}
              <Pick value={s.timeItemId ?? ""} empty={l("Article par défaut", "Default item")} onChange={(v) => void save({ timeItemId: v })} /></label>
            <label className="text-xs">{l("Article pour l'impôt personnel (T1)", "Item for personal tax (T1)")}
              <Pick value={s.taxT1ItemId ?? ""} empty={l("Article pour le temps facturé", "Item for billed time")} onChange={(v) => void save({ taxT1ItemId: v })} /></label>
            <label className="text-xs">{l("Article pour l'impôt de compagnie (T2)", "Item for corporate tax (T2)")}
              <Pick value={s.taxT2ItemId ?? ""} empty={l("Article pour le temps facturé", "Item for billed time")} onChange={(v) => void save({ taxT2ItemId: v })} /></label>
            <label className="text-xs">{l("Code de taxe TPS/TVQ", "GST/QST tax code")}
              <select className="input !py-1 text-xs" value={s.taxCodeId ?? ""} onChange={(e) => void save({ taxCodeId: e.target.value })}>
                <option value="">{l("Aucun : taxes en lignes séparées", "None: taxes as their own lines")}</option>
                {(codes.data?.rows ?? []).map((c) => <option key={c.Id} value={c.Id}>{c.Name}{codes.data?.detected.taxable === c.Id ? ` · ${l("détecté", "detected")}` : ""}</option>)}
              </select></label>
            <label className="text-xs">{l("Code de taxe exonéré (lignes non taxables)", "Exempt tax code (non-taxable lines)")}
              <select className="input !py-1 text-xs" value={s.exemptTaxCodeId ?? ""} onChange={(e) => void save({ exemptTaxCodeId: e.target.value })}>
                <option value="">{l("Détection automatique", "Detect automatically")}</option>
                {(codes.data?.rows ?? []).map((c) => <option key={c.Id} value={c.Id}>{c.Name}{codes.data?.detected.exempt === c.Id ? ` · ${l("détecté", "detected")}` : ""}</option>)}
              </select></label>
            <label className="flex items-end gap-2 pb-1 text-xs"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={s.taxAuto} onChange={(e) => void save({ taxAuto: e.target.checked })} />{l("Utiliser le code TPS/TVQ détecté quand aucun n'est choisi", "Use the detected GST/QST code when none is chosen")}</label>
          </div>
          <div>
            <h4 className="mb-1 text-xs font-semibold">{l("Article QuickBooks de chaque service", "QuickBooks item of each service")}</h4>
            {items.data?.services.length ? (
              <table className="w-full text-xs"><tbody>
                {items.data.services.map((sv) => (
                  <tr key={sv.id} className="border-t border-white/10"><td className="py-1 pr-2">{sv.name}{!sv.active && <span className="text-muted"> ({l("inactif", "inactive")})</span>}</td>
                    <td className="py-1"><Pick value={sv.itemId ?? ""} empty={l("Article par défaut", "Default item")} onChange={(v) => void run(async () => { await api("/api/accounting/quickbooks/items/map", { method: "PUT", body: { serviceId: sv.id, itemId: v || null } }); await items.refetch(); return l(`${sv.name} : ${nameOf(v) || "article par défaut"}.`, `${sv.name}: ${nameOf(v) || "default item"}.`); })} /></td>
                    <td className="py-1 pl-2"><button className="btn !py-0.5 text-xs" title={l("Créer cet article dans QuickBooks s'il manque", "Create this item in QuickBooks if missing")} onClick={() => void run(async () => { await api("/api/accounting/quickbooks/items/create", { body: { name: sv.name, serviceId: sv.id } }); await items.refetch(); return l(`Article « ${sv.name} » prêt dans QuickBooks.`, `Item "${sv.name}" ready in QuickBooks.`); })}>{l("Créer", "Create")}</button></td></tr>
                ))}
              </tbody></table>
            ) : <p className="text-xs text-muted">{l("Aucun service au catalogue.", "No service in the catalogue.")}</p>}
          </div>
        </div>)}
    </section>
  );
}
