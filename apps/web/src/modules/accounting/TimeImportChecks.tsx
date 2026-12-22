import type { AnalyzeResult, ImportRow, RowIssue } from "@hexa/shared/timeImport";
import { useL } from "../../lib/l";
import { Chip, Empty, errMsg } from "../../components/kit";
import { BLOCKING, allowedDecisions, issuesOf, needsDecision, skippedByTarget, validDecision, type Choices, type Decision, type Extra } from "./timeImportPlan";
import { Choice, Paged, RowFacts, useIssueText } from "./TimeImportParts";

const ORDER: RowIssue[] = ["no_hours", "no_client", "no_employee", "bad_date", "no_status", "duplicate_in_portal", "duplicate_in_file", "tax_client_type", "hours_high", "already_imported"];

interface Props {
  a: AnalyzeResult; choices: Choices; extra: Extra; asked: ReadonlySet<number>;
  /** Rows the server says push a day over 24 h. */
  overDay: ReadonlySet<number>;
  decide: (rows: ImportRow[], d: Decision | null) => void;
  setIncludeBilled: (v: boolean) => void;
  loading: boolean; error: unknown;
}

export function ChecksStep({ a, choices, extra, asked, overDay, decide, setIncludeBilled, loading, error }: Props) {
  const l = useL();
  const text = useIssueText();
  const labels: Record<Decision, string> = { import: l("Importer quand même", "Import anyway"), import_unbilled: l("Non facturé", "Unbilled"), import_billed: l("Déjà facturé", "Already billed"), skip: l("Ignorer", "Skip") };
  const out = skippedByTarget(a, choices);
  const open = (r: ImportRow) => !out.has(r.row) && needsDecision(r, choices, extra, asked) && !validDecision(a, choices, r, extra);
  const relevant = (r: ImportRow) => !out.has(r.row) && (needsDecision(r, choices, extra, asked) || r.issues.includes("already_imported"));
  const groups = ORDER.map((issue) => ({ issue, rows: a.rows.filter((r) => relevant(r) && issuesOf(r, extra).includes(issue)) })).filter((g) => g.rows.length);
  const grouped = new Set(groups.flatMap((g) => g.rows.map((r) => r.row)));
  const tooLong = a.rows.filter((r) => overDay.has(r.row));
  // Rows skipped by the person that no longer show anywhere else, so the choice can still be undone.
  const skipped = a.rows.filter((r) => choices.decisions[r.row]?.d === "skip" && !grouped.has(r.row) && !overDay.has(r.row));
  const left = a.rows.filter(open).length;

  const card = (r: ImportRow, only?: Decision[]) => {
    const current = validDecision(a, choices, r, extra);
    const detail = extra[r.row]?.detail;
    const already = r.issues.includes("already_imported");
    return (
      <div key={r.row} className="glass-flat space-y-2 p-3" style={open(r) ? { borderColor: "var(--warn)" } : undefined}>
        <RowFacts r={r} />
        {detail && <p className="text-xs text-warn">{detail}</p>}
        {!already && (
          <div className="flex flex-wrap gap-2" role="group" aria-label={l(`Décision pour la ligne ${r.row}`, `Decision for row ${r.row}`)}>
            {(only ?? allowedDecisions(r)).map((d) => <Choice key={d} on={current === d} onClick={() => decide([r], current === d ? null : d)}>{labels[d]}</Choice>)}
            {choices.decisions[r.row] && !current && <span className="text-xs text-warn">{l("À décider de nouveau : la situation de cette ligne a changé.", "Decide again: something changed on this line.")}</span>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="glass space-y-2 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={left ? "warn" : "ok"}>{left ? l(`${left} ligne(s) à décider`, `${left} line(s) to decide`) : l("Rien à décider", "Nothing to decide")}</Chip>
          {loading && <span role="status" className="text-muted">{l("Vérification avec le portail…", "Checking against the portal…")}</span>}
        </div>
        {!!error && <p role="alert" className="text-danger">{errMsg(error)}</p>}
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand)]" checked={choices.includeBilled} onChange={(e) => setIncludeBilled(e.target.checked)} />
          <span>{l("Garder aussi les lignes déjà facturées comme historique non facturable", "Also keep already billed lines as non billable history")}</span></label>
      </div>

      {!groups.length && !tooLong.length && !loading && <div className="glass"><Empty>{l("Aucune ligne à vérifier.", "No line to check.")}</Empty></div>}

      {groups.map((g) => {
        const t = text(g.issue);
        const actions: Decision[] = BLOCKING.includes(g.issue) ? ["skip"] : g.issue === "no_status" ? ["import_unbilled", "import_billed", "skip"] : g.issue === "already_imported" ? [] : ["import", "skip"];
        return (
          <section key={g.issue} className="glass space-y-2 p-4">
            <h2 className="font-semibold">{t.title} ({g.rows.length})</h2>
            <p className="text-sm text-muted">{t.help}</p>
            {actions.length > 0 && g.rows.length > 1 && (
              <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted">{l("Appliquer à tout le groupe :", "Apply to the whole group:")}</span>
                {actions.map((d) => <button type="button" key={d} className="btn !py-1.5" onClick={() => decide(g.rows.filter((r) => allowedDecisions(r).includes(d)), d)}>{labels[d]}</button>)}
              </div>
            )}
            <Paged items={g.rows} size={25} render={(r) => card(r)} />
          </section>
        );
      })}

      {tooLong.length > 0 && (
        <section className="glass space-y-2 p-4">
          <h2 className="font-semibold">{l("Plus de 24 h dans une journée", "More than 24 h in one day")} ({tooLong.length})</h2>
          <p className="text-sm text-muted">{l("Ces lignes font dépasser 24 h pour une même personne le même jour. Ignorez la ligne en trop, ou corrigez le fichier Excel et importez-le de nouveau.", "These lines push one person over 24 h on the same day. Skip the extra line, or fix the Excel file and import it again.")}</p>
          <Paged items={tooLong} size={25} render={(r) => card(r, ["skip"])} />
        </section>
      )}

      {skipped.length > 0 && (
        <section className="glass space-y-2 p-4">
          <h2 className="font-semibold">{l("Lignes que vous ignorez", "Lines you are skipping")} ({skipped.length})</h2>
          <Paged items={skipped} size={25} render={(r) => (
            <div key={r.row} className="glass-flat space-y-2 p-3"><RowFacts r={r} /><button type="button" className="btn !py-1" onClick={() => decide([r], null)}>{l("Ne plus ignorer", "Stop skipping")}</button></div>)} />
        </section>
      )}
    </div>
  );
}
