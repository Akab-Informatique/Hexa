import { useState } from "react";
import { Check } from "lucide-react";
import type { AnalyzeResult, ImportRow, PreviewResult, Problem } from "@hexa/shared/timeImport";
import { money, useL, useLocale } from "../../lib/l";
import { Chip, errMsg } from "../../components/kit";
import { sameHours } from "./timeImportPlan";
import { Paged, useHours, useIssueText } from "./TimeImportParts";

interface Props {
  a: AnalyzeResult; preview: PreviewResult | null; loading: boolean; error: unknown;
  /** Steps of the screen that are not finished (nothing can be imported while there is one). */
  unfinished: { step: number; label: string }[];
  goTo: (step: number) => void; retry: () => void;
  committing: boolean; commitError: string;
  onCommit: () => void;
}

export function ReviewStep({ a, preview: p, loading, error, unfinished, goTo, retry, committing, commitError, onCommit }: Props) {
  const l = useL();
  const loc = useLocale();
  const h = useHours();
  const issueText = useIssueText();
  const [compared, setCompared] = useState(false);
  const [typed, setTyped] = useState("");

  if (error) return <div className="glass space-y-3 p-4 text-sm">{commitError && <p role="alert" className="text-danger">{commitError}</p>}<p role="alert" className="text-danger">{errMsg(error)}</p><button type="button" className="btn" onClick={retry}>{l("Réessayer", "Try again")}</button></div>;
  if (!p || loading) return <div className="glass p-8 text-center text-sm text-muted" role="status">{l("Vérification en cours…", "Checking…")}</div>;

  const rows = a.rows.length;
  const parts = [
    { label: l("À facturer (va dans « À approuver »)", "To bill (goes to “To approve”)"), rows: p.toBill.rows, hours: p.toBill.excelHours },
    { label: l("Historique (déjà facturé, non facturable)", "History (already billed, not billable)"), rows: p.history.rows, hours: p.history.hours },
    { label: l("Temps interne", "Internal time"), rows: p.internal.rows, hours: p.internal.hours },
    { label: l("Ignorées (ne sont pas importées)", "Skipped (not imported)"), rows: p.skipped.rows, hours: p.skipped.hours },
  ];
  const sum = parts.reduce((s, x) => ({ rows: s.rows + x.rows, hours: s.hours + x.hours }), { rows: 0, hours: 0 });
  // The server's verdict and this screen's own addition must both agree.
  const balanced = p.balanced && sum.rows === rows && sameHours(sum.hours, a.totalHours);
  const toImport = p.toBill.rows + p.history.rows + p.internal.rows;
  // The server is confirmed with the number of lines to bill (and their hours).
  const confirmed = compared && typed.trim() === String(p.toBill.rows);
  const canImport = p.ready && balanced && !unfinished.length && toImport > 0 && confirmed && !committing;

  const problemText = (x: Problem) => {
    const n = x.name ? ` « ${x.name} »` : "";
    return ({
      client_unresolved: { step: 2, t: l(`Client à choisir${n}`, `Client to choose${n}`) },
      row_client_unresolved: { step: 2, t: l(`Client à choisir ligne par ligne${n}`, `Client to choose line by line${n}`) },
      target_missing: { step: 2, t: l(`Un client ou une personne choisi n'existe plus${n}`, `A chosen client or person no longer exists${n}`) },
      employee_unresolved: { step: 3, t: l(`Employé à choisir${n}`, `Employee to choose${n}`) },
      service_unresolved: { step: 3, t: l(`Service sans titre${n}`, `Service without a title${n}`) },
      row_decision_needed: { step: 4, t: l("Lignes à décider", "Lines to decide") },
      day_over_24h: { step: 4, t: l(`Plus de 24 h dans une journée${n}`, `More than 24 h in one day${n}`) },
    })[x.code];
  };
  const source = (s: string) => ({ task: l("taux de la tâche", "task rate"), contract: l("taux du contrat", "contract rate"), client: l("taux du client", "client rate"), default: l("taux par défaut du cabinet", "firm default rate") })[s] ?? s;
  const totals = p.toBill.clients.reduce((s, c) => ({ rows: s.rows + c.rows, excel: s.excel + c.excelHours, portal: s.portal + c.portalHours, amount: s.amount + c.amount }), { rows: 0, excel: 0, portal: 0, amount: 0 });
  const byRow = new Map<number, ImportRow>(a.rows.map((r) => [r.row, r]));
  const reason = (s: string) => ({
    skipped: l("Ignorée par votre choix", "Skipped by your choice"),
    client_skipped: l("« Ne pas importer » choisi pour ce client", "“Do not import” chosen for this client"),
    billed: l("Déjà facturée", "Already billed"),
    already_imported: issueText("already_imported").title,
    decision_needed: l("En attente de votre décision", "Waiting for your decision"),
    unresolved: l("Il manque un choix (client, employé ou service)", "A choice is missing (client, employee or service)"),
  } as Record<string, string>)[s] ?? s;

  return (
    <div className="space-y-4">
      {(unfinished.length > 0 || p.problems.length > 0) && (
        <section className="glass space-y-2 p-4 text-sm" style={{ borderColor: "var(--danger)" }} role="alert">
          <h2 className="font-semibold text-danger">{l("À régler avant d'importer", "Fix before importing")}</h2>
          {unfinished.map((u) => <div key={u.step} className="flex flex-wrap items-center gap-2"><span>{u.label}</span><button type="button" className="btn !py-1" onClick={() => goTo(u.step)}>{l("Aller à l'étape", "Go to step")} {u.step}</button></div>)}
          {p.problems.map((x, i) => {
            const t = problemText(x);
            return <div key={i} className="flex flex-wrap items-center gap-2"><span>{t.t}{x.rows.length ? ` · ${l("ligne(s)", "row(s)")} ${x.rows.slice(0, 10).join(", ")}${x.rows.length > 10 ? "…" : ""}` : ""}</span><button type="button" className="btn !py-1" onClick={() => goTo(t.step)}>{l("Aller à l'étape", "Go to step")} {t.step}</button></div>;
          })}
        </section>
      )}

      <section className="glass p-4">
        <h2 className="mb-2 font-semibold">{l("Le compte y est-il ?", "Does it add up?")}</h2>
        <div className="overflow-x-auto">
          <table className="grid"><thead><tr><th /><th className="text-right">{l("Lignes", "Lines")}</th><th className="text-right">{l("Heures", "Hours")}</th></tr></thead>
            <tbody>
              <tr><td className="font-semibold">{l("Fichier Excel", "Excel file")}</td><td className="text-right font-semibold">{rows}</td><td className="whitespace-nowrap text-right font-semibold">{h(a.totalHours)}</td></tr>
              {parts.map((x, i) => <tr key={x.label}><td>{i ? "+ " : "= "}{x.label}</td><td className="text-right">{x.rows}</td><td className="whitespace-nowrap text-right">{h(x.hours)}</td></tr>)}
            </tbody></table>
        </div>
        {balanced ? <p className="mt-2 flex items-center gap-2 font-semibold" style={{ color: "var(--ok)" }}><Check size={16} />{l("Tout concorde", "Everything adds up")}</p>
          : <p role="alert" className="mt-2 font-semibold text-danger">{l(`Ça ne concorde pas : ${sum.rows} lignes et ${h(sum.hours)} au lieu de ${rows} et ${h(a.totalHours)}. L'import est bloqué.`, `It does not add up: ${sum.rows} lines and ${h(sum.hours)} instead of ${rows} and ${h(a.totalHours)}. Import is blocked.`)}</p>}
      </section>

      <section className="glass p-4">
        <h2 className="mb-2 font-semibold">{l("À facturer, par client", "To bill, by client")} ({p.toBill.clients.length})</h2>
        <div className="overflow-x-auto">
          <table className="grid"><thead><tr>
            <th>{l("Client du portail", "Portal client")}</th><th>{l("Noms dans le fichier", "Names in the file")}</th><th className="text-right">{l("Lignes", "Lines")}</th><th className="text-right">{l("Heures Excel", "Excel hours")}</th><th className="text-right">{l("Heures à facturer", "Hours to bill")}</th><th>{l("Taux", "Rate")}</th><th className="text-right">{l("Montant", "Amount")}</th>
          </tr></thead>
            <tbody>
              <Paged items={p.toBill.clients} size={100} render={(c) => (
                <tr key={c.clientId ?? c.clientName}>
                  <td className="font-medium">{c.clientName}</td>
                  <td className="text-xs text-muted">{c.fileNames.join(", ")}</td>
                  <td className="text-right">{c.rows}</td>
                  <td className="whitespace-nowrap text-right">{h(c.excelHours)}</td>
                  <td className="whitespace-nowrap text-right">{h(c.portalHours)}</td>
                  <td>{c.rates.map((r, i) => <div key={i}><span className="whitespace-nowrap">{money(r.rate, loc)}{c.rates.length > 1 && <span className="text-xs text-muted"> × {h(r.hours)}</span>}</span> {r.rate === 0 ? <Chip tone="danger">{l("Taux à 0 $", "Rate is $0")}</Chip> : r.source === "default" ? <Chip tone="warn">{source(r.source)}</Chip> : <span className="text-xs text-muted">{source(r.source)}</span>}</div>)}</td>
                  <td className="whitespace-nowrap text-right">{money(c.amount, loc)}</td>
                </tr>)} />
              <tr><td className="font-semibold">{l("Total", "Total")}</td><td /><td className="text-right font-semibold">{totals.rows}</td><td className="whitespace-nowrap text-right font-semibold">{h(totals.excel)}</td><td className="whitespace-nowrap text-right font-semibold">{h(totals.portal)}</td><td /><td className="whitespace-nowrap text-right font-semibold">{money(totals.amount, loc)}</td></tr>
            </tbody></table>
        </div>
        <p className="mt-2 text-xs text-muted">{l("Montants avant les frais de 5 % et les taxes, ajoutés à la facturation. De petits écarts d'heures viennent de l'arrondi à la minute et à 2 décimales.", "Amounts before the 5 % fee and taxes, added at invoicing. Small differences in hours come from rounding to the minute and to 2 decimals.")}</p>
      </section>

      {p.skipped.list.length > 0 && (
        <details className="glass p-4 text-sm">
          <summary className="cursor-pointer font-semibold">{l("Lignes ignorées et pourquoi", "Skipped lines and why")} ({p.skipped.list.length})</summary>
          <ul className="mt-2 max-h-80 space-y-1 overflow-auto">
            <Paged items={p.skipped.list} size={100} render={(s) => { const r = byRow.get(s.row); return <li key={s.row} className="text-xs"><b>{l("Ligne", "Row")} {s.row}</b>{r ? ` · ${r.client || "—"} · ${r.employee || "—"} · ${r.hours === null ? "—" : h(r.hours)}` : ""} <span className="text-muted">· {reason(s.reason)}</span></li>; }} />
          </ul>
        </details>
      )}

      <form className="glass space-y-3 p-4 text-sm" onSubmit={(e) => { e.preventDefault(); if (canImport) onCommit(); }}>
        <h2 className="font-semibold">{l("Confirmer l'import", "Confirm the import")}</h2>
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={compared} onChange={(e) => setCompared(e.target.checked)} /><span>{l("J'ai comparé les heures par client", "I have compared the hours by client")}</span></label>
        <label className="block"><span className="label">{l(`Tapez ${p.toBill.rows} (le nombre de lignes à facturer) pour confirmer l'import de ${toImport} ligne(s)`, `Type ${p.toBill.rows} (the number of lines to bill) to confirm importing ${toImport} line(s)`)}</span><input className="input !w-40" inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={String(p.toBill.rows)} /></label>
        {commitError && <p role="alert" className="text-danger">{commitError}</p>}
        <button type="submit" className="btn btn-primary" disabled={!canImport}>{committing ? l("Importation…", "Importing…") : l(`Importer ${toImport} ligne(s)`, `Import ${toImport} line(s)`)}</button>
      </form>
    </div>
  );
}
