import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, Upload } from "lucide-react";
import type { AnalyzeResult, ImportBatch, ImportRow } from "@hexa/shared/timeImport";
import { api } from "../../lib/api";
import { fmtDate, useL, useLocale } from "../../lib/l";
import { Chip, Empty, errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";
import { sameHours, sumHours } from "./timeImportPlan";
import { useHours } from "./TimeImportParts";

export function FileStep({ analysis, busy, error, onFile }: { analysis: AnalyzeResult | null; busy: boolean; error: string; onFile: (f: File) => void }) {
  const l = useL();
  const loc = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div className="space-y-4">
      <div className="glass p-6 text-center" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f && !busy) onFile(f); }} style={over ? { borderColor: "var(--brand)" } : undefined}>
        <p className="mb-3 text-sm text-muted">{l("Déposez ici la feuille de temps Excel (.xlsx, 5 Mo max), ou choisissez-la.", "Drop the Excel timesheet here (.xlsx, 5 MB max), or choose it.")}</p>
        <input ref={input} type="file" hidden accept=".xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => input.current?.click()}><Upload size={15} />{busy ? l("Lecture du fichier…", "Reading the file…") : analysis ? l("Choisir un autre fichier", "Choose another file") : l("Choisir le fichier", "Choose the file")}</button>
        <p className="mt-3 text-xs text-muted">{l("Rien n'est enregistré avant la confirmation à la dernière étape.", "Nothing is saved before you confirm at the last step.")}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </div>

      {analysis && <Facts a={analysis} />}
      {analysis?.previousImport && (
        <p role="alert" className="glass p-4 text-sm text-warn">{l(`Attention : ce même fichier a déjà été importé le ${fmtDate(analysis.previousImport.at, loc)} par ${analysis.previousImport.by}. Les lignes déjà importées seront ignorées.`, `Warning: this very file was already imported on ${fmtDate(analysis.previousImport.at, loc)} by ${analysis.previousImport.by}. Lines already imported will be skipped.`)}</p>
      )}
      <Batches />
    </div>
  );
}

function Facts({ a }: { a: AnalyzeResult }) {
  const l = useL();
  const h = useHours();
  const groups: [string, ImportRow[]][] = [
    [l("Non facturé", "Unbilled"), a.rows.filter((r) => r.state === "unbilled")],
    [l("Déjà facturé", "Already billed"), a.rows.filter((r) => r.state === "billed")],
    [l("Sans statut", "No status"), a.rows.filter((r) => r.state === "unknown")],
  ];
  const diff = a.fileTotalHours === null ? 0 : a.totalHours - a.fileTotalHours;
  return (
    <div className="glass space-y-3 p-4 text-sm">
      <p><b>{a.fileName}</b> · {a.rows.length} {l("lignes de temps", "time lines")} · <b>{h(a.totalHours)}</b> {l("au total", "in total")}{!sameHours(sumHours(a.rows), a.totalHours) && <span className="text-danger"> ({l("somme des lignes", "sum of the lines")} : {h(sumHours(a.rows))})</span>}</p>
      {a.fileTotalHours === null ? <p className="text-muted">{l("Le fichier n'a pas de ligne de total : impossible de comparer.", "The file has no total line: nothing to compare with.")}</p>
        : sameHours(diff, 0) ? <p style={{ color: "var(--ok)" }}>{l(`Total du fichier Excel : ${h(a.fileTotalHours)} — concorde`, `Excel file total: ${h(a.fileTotalHours)} — matches`)}</p>
          : <p role="alert" className="text-danger">{l(`Total du fichier Excel : ${h(a.fileTotalHours)} — différence de ${h(diff)} avec les lignes lues. Vérifiez le fichier avant de continuer.`, `Excel file total: ${h(a.fileTotalHours)} — ${h(diff)} difference with the lines read. Check the file before going on.`)}</p>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {groups.map(([label, rows]) => <div key={label} className="glass-flat p-3"><div className="text-xs text-muted">{label}</div><div className="text-lg font-semibold">{h(sumHours(rows))}</div><div className="text-xs text-muted">{rows.length} {l("lignes", "lines")}</div></div>)}
      </div>
      {a.ignoredRows.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted">{a.ignoredRows.length} {l("rangée(s) du fichier ignorée(s) (vides ou totaux)", "file row(s) ignored (empty or totals)")}</summary>
          <ul className="mt-2 max-h-48 overflow-auto text-xs text-muted">{a.ignoredRows.map((r) => <li key={r.row}>{l("Ligne", "Row")} {r.row} · {r.reason === "total" ? l("total", "total") : l("vide", "empty")}{r.text ? ` · ${r.text}` : ""}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function Batches() {
  const l = useL();
  const loc = useLocale();
  const h = useHours();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["time-import-batches"], queryFn: () => api<ImportBatch[]>("/api/accounting/time-import/batches") });
  const [undo, setUndo] = useState<ImportBatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const go = async () => {
    if (!undo) return;
    setBusy(true); setError("");
    try {
      const r = await api<{ removed: number }>(`/api/accounting/time-import/batches/${undo.id}/undo`, { method: "POST" });
      setUndo(null); setMsg(l(`Import annulé : ${r.removed} entrée(s) retirée(s).`, `Import undone: ${r.removed} entry(ies) removed.`));
      await Promise.all(["time-import-batches", "billing-items", "billing-summary"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <section className="glass p-4">
      <h2 className="mb-2 font-semibold">{l("Imports précédents", "Past imports")}</h2>
      {msg && <p role="status" className="mb-2 text-sm" style={{ color: "var(--ok)" }}>{msg}</p>}
      {q.error ? <p role="alert" className="text-sm text-danger">{errMsg(q.error)}</p> : !q.data?.length ? <Empty>{q.isLoading ? "…" : l("Aucun import pour l'instant.", "No imports yet.")}</Empty> : (
        <ul className="space-y-2">{q.data.map((b) => (
          <li key={b.id} className="glass-flat flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0 break-words">
              <b>{b.fileName}</b>
              <p className="text-xs text-muted">{fmtDate(b.at, loc)} · {b.by} · {b.entries} {l("entrée(s)", "entry(ies)")} · {h(b.billedHours)} {l("à facturer", "to bill")}</p>
              {!b.undoneAt && !b.canUndo && <p className="text-xs text-warn">{l(`Annulation impossible : ${b.blocked || l("des", "some")} entrée(s) ont été approuvées, facturées ou modifiées depuis.`, `Cannot undo: ${b.blocked || "some"} entry(ies) were approved, invoiced or changed since.`)}</p>}
            </div>
            {b.undoneAt ? <Chip tone="off">{l("Annulé le", "Undone on")} {fmtDate(b.undoneAt, loc)}</Chip> : <button type="button" className="btn btn-danger" disabled={!b.canUndo} onClick={() => { setError(""); setMsg(""); setUndo(b); }}><Trash2 size={14} />{l("Annuler cet import", "Undo this import")}</button>}
          </li>))}</ul>
      )}
      {undo && (
        <Modal title={l("Annuler cet import", "Undo this import")} onClose={() => setUndo(null)}>
          <p className="mb-3 text-sm">{l(`Les ${undo.entries} entrée(s) de temps importées de « ${undo.fileName} » seront retirées du portail. Le fichier Excel n'est pas touché.`, `The ${undo.entries} time entries imported from “${undo.fileName}” will be removed from the portal. The Excel file is not touched.`)}</p>
          {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={() => setUndo(null)}>{l("Garder l'import", "Keep the import")}</button><button type="button" className="btn btn-danger" disabled={busy} onClick={() => void go()}>{l("Annuler cet import", "Undo this import")}</button></div>
        </Modal>
      )}
    </section>
  );
}
