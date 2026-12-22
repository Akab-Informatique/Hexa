import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { AnalyzeResult, ClientTarget, CommitRequest, CommitResult, ImportRow, PreviewResult } from "@hexa/shared/timeImport";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { PageHeader } from "../../components/ui";
import * as P from "./timeImportPlan";
import { FileStep } from "./TimeImportFile";
import { ClientsStep } from "./TimeImportClients";
import { PeopleStep } from "./TimeImportPeople";
import { ChecksStep } from "./TimeImportChecks";
import { ReviewStep } from "./TimeImportReview";
import { useHours } from "./TimeImportParts";

const MAX_BYTES = 5 * 1024 * 1024;
const readB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(new Error("read")); r.readAsDataURL(f); });

interface Loaded { fileName: string; fileB64: string; a: AnalyzeResult }
interface Done { result: CommitResult; from: string; to: string }

export default function TimeImportPage() {
  const l = useL();
  const h = useHours();
  const qc = useQueryClient();
  // Everything stays in memory only: nothing from the file is written to the browser's storage.
  const [file, setFile] = useState<Loaded | null>(null);
  const [choices, setChoices] = useState<P.Choices>(P.emptyChoices);
  const [step, setStep] = useState(1);
  const [clientsOk, setClientsOk] = useState("");
  const [peopleOk, setPeopleOk] = useState("");
  const [found, setFound] = useState<{ key: string; rows: P.Extra }>({ key: "", rows: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState("");
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    if (!file) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [file]);

  const a = file?.a ?? null;
  const analyze = async (fileName: string, fileB64: string) => api<AnalyzeResult>("/api/accounting/time-import/analyze", { body: { fileName, fileB64 } });

  const onFile = async (f: File) => {
    setError("");
    if (!/\.xlsx$/i.test(f.name)) { setError(l("Choisissez un fichier Excel .xlsx.", "Choose an Excel .xlsx file.")); return; }
    if (f.size > MAX_BYTES) { setError(l("Le fichier dépasse 5 Mo.", "The file is larger than 5 MB.")); return; }
    if (file && !window.confirm(l("Choisir un autre fichier efface les choix déjà faits. Continuer ?", "Choosing another file clears the choices already made. Continue?"))) return;
    setBusy(true);
    try {
      const fileB64 = await readB64(f);
      const r = await analyze(f.name, fileB64);
      setFile({ fileName: f.name, fileB64, a: r });
      setChoices(P.emptyChoices()); setClientsOk(""); setPeopleOk(""); setFound({ key: "", rows: {} }); setDone(null); setCommitError("");
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  /** Reads the same file again (new clients or accounts), keeping every choice. */
  const refresh = async () => {
    if (!file) return;
    setBusy(true); setError("");
    try { const r = await analyze(file.fileName, file.fileB64); setFile({ ...file, a: r }); }
    catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  const clients = useMemo(() => (a ? P.clientStates(a, choices) : []), [a, choices]);
  const employees = useMemo(() => (a ? P.employeeStates(a, choices) : []), [a, choices]);

  // What the server found once names are mapped is kept for as long as the mapping does not change.
  const mapping = useMemo(() => (a ? P.mappingKey(P.buildPlan(a, choices, {})) : ""), [a, choices]);
  const extra = found.key === mapping ? found.rows : {};
  const plan = useMemo(() => (a ? P.buildPlan(a, choices, found.key === mapping ? found.rows : {}) : null), [a, choices, found, mapping]);
  const planKey = plan ? JSON.stringify(plan) : "";

  const preview = useQuery({
    queryKey: ["time-import-preview", a?.sha256, step === 5 ? planKey : mapping],
    queryFn: async () => ({ mapping, planKey, result: await api<PreviewResult>("/api/accounting/time-import/preview", { body: { fileName: file!.fileName, fileB64: file!.fileB64, plan } }) }),
    enabled: !!file && !done && step >= 4,
    placeholderData: keepPreviousData,
    staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, retry: false,
  });
  useEffect(() => {
    const d = preview.data;
    if (!d || preview.isPlaceholderData || !d.result.rowIssues.length) return;
    setFound((old) => {
      const rows: P.Extra = old.key === d.mapping ? { ...old.rows } : {};
      let changed = old.key !== d.mapping;
      for (const r of d.result.rowIssues) {
        const had = rows[r.row]?.issues ?? [];
        const issues = [...new Set([...had, ...r.issues])];
        if (issues.length !== had.length || (r.detail && rows[r.row]?.detail !== r.detail)) { rows[r.row] = { issues, detail: r.detail }; changed = true; }
      }
      return changed ? { key: d.mapping, rows } : old;
    });
  }, [preview.data, preview.isPlaceholderData]);

  const current = preview.data && preview.data.mapping === mapping ? preview.data : null;
  const asked = useMemo(() => P.askedRows(current?.result.problems), [current]);
  const overDay = useMemo(() => new Set((current?.result.problems ?? []).filter((p) => p.code === "day_over_24h").flatMap((p) => p.rows)), [current]);

  const clientsDone = !!a && clients.filter((s) => s.required).every((s) => s.done) && (!clients.some((s) => s.required && P.isPrefilled(s.m)) || clientsOk === P.clientSignature(clients));
  const peopleDone = !!a && employees.filter((s) => s.required).every((s) => s.target) && (!employees.some((s) => s.required && P.isPrefilled(s.m)) || peopleOk === P.employeeSignature(employees)) && !P.untitledServices(a, choices).length;
  const checksDone = !!a && P.pendingRows(a, choices, extra, asked).length === 0;
  const complete = [!!a && a.rows.length > 0, clientsDone, peopleDone, checksDone && !!current];

  const names = [l("Fichier", "File"), l("Clients", "Clients"), l("Employés et services", "Employees and services"), l("À vérifier", "To check"), l("Vérification finale", "Final check")];
  const unfinished = [
    { step: 2, ok: clientsDone, label: l("Les clients ne sont pas tous choisis et vérifiés.", "Clients are not all chosen and checked.") },
    { step: 3, ok: peopleDone, label: l("Les employés ou les services ne sont pas terminés.", "Employees or services are not finished.") },
    { step: 4, ok: checksDone, label: l("Des lignes attendent encore une décision.", "Some lines still wait for a decision.") },
  ].filter((x) => !x.ok);
  const goTo = (n: number) => { setStep(n); window.scrollTo({ top: 0 }); document.querySelector("main")?.scrollTo({ top: 0 }); };

  const patch = (p: (c: P.Choices) => Partial<P.Choices>) => { setCommitError(""); setChoices((c) => ({ ...c, ...p(c) })); };
  const without = <T,>(o: Record<string, T>, k: string | number) => { const n = { ...o }; delete n[k]; return n; };
  const setClient = (name: string, t: ClientTarget | null) => patch((c) => ({ clients: t ? { ...c.clients, [name]: t } : without(c.clients, name) }));
  const setRow = (row: number, t: ClientTarget | null) => patch((c) => ({ rowClients: t ? { ...c.rowClients, [row]: t } : without(c.rowClients, row) }));
  const decide = (rows: ImportRow[], d: P.Decision | null) => patch((c) => {
    const next = { ...c.decisions };
    for (const r of rows) {
      if (!d) delete next[r.row];
      else next[r.row] = { d, seen: P.issuesOf(r, extra), ctx: P.decisionContext(a!, c, r) };
    }
    return { decisions: next };
  });

  const commit = async () => {
    const p = preview.data;
    if (!file || !plan || !p || p.planKey !== planKey) return;
    const { toBill, history, internal } = p.result;
    const body: CommitRequest = { fileName: file.fileName, fileB64: file.fileB64, sha256: file.a.sha256, plan, confirm: { rows: toBill.rows + history.rows + internal.rows, portalHours: toBill.portalHours } };
    // Period of what goes to approval, for the link shown afterwards.
    const dates = P.importedRows(file.a, choices).filter((r) => r.date && (choices.decisions[r.row]?.d === "import_unbilled" || r.state === "unbilled")).map((r) => r.date!).sort();
    setCommitting(true); setCommitError("");
    try {
      const result = await api<CommitResult>("/api/accounting/time-import/commit", { body });
      setDone({ result, from: dates[0] ?? "", to: dates[dates.length - 1] ?? "" });
      setFile(null); setChoices(P.emptyChoices()); setStep(1);
      await Promise.all(["time-import-batches", "billing-items", "billing-summary"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (e) {
      setCommitError(`${errMsg(e)} ${l("Avant de recommencer, regardez à l'étape 1 dans « Imports précédents » si l'import a été fait.", "Before trying again, look under “Past imports” at step 1 to see whether it was done.")}`);
      void preview.refetch();
    } finally { setCommitting(false); }
  };

  const approvals = done?.from ? `/accounting/approvals?tab=pending&period=custom&from=${done.from}&to=${done.to}` : "/accounting/approvals?tab=pending";

  return (
    <>
      <PageHeader title={l("Importer du temps (Excel)", "Import time (Excel)")} subtitle={l("Le temps non facturé du fichier va dans « À approuver »", "Unbilled time in the file goes to “To approve”")}
        actions={<Link className="btn" to="/accounting/approvals"><ArrowLeft size={15} />{l("Travail à facturer", "Work to bill")}</Link>} />

      {done ? (
        <div className="glass space-y-3 p-6 text-sm" role="status">
          <h2 className="flex items-center gap-2 text-lg font-semibold" style={{ color: "var(--ok)" }}><Check size={20} />{l("Import terminé et vérifié", "Import done and verified")}</h2>
          <p>{done.result.entries} {l("entrée(s) de temps créée(s)", "time entry(ies) created")} · {done.result.billingItems} {l("ligne(s) à approuver", "line(s) to approve")} · <b>{h(done.result.hoursToBill)}</b> {l("à facturer", "to bill")}</p>
          <p className="text-muted">{l("Le temps garde sa date d'origine : il peut remonter à plusieurs mois. Le bouton ci-dessous ouvre « À approuver » sur la bonne période.", "Time keeps its original date: it may go back several months. The button below opens “To approve” on the right period.")}</p>
          <div className="flex flex-wrap gap-2">
            <Link className="btn btn-primary" to={approvals}>{l("Voir dans « À approuver »", "See in “To approve”")}</Link>
            <button type="button" className="btn" onClick={() => setDone(null)}>{l("Importer un autre fichier", "Import another file")}</button>
          </div>
        </div>
      ) : (
        <>
          <nav aria-label={l("Étapes", "Steps")} className="mb-4">
            <ol className="flex flex-wrap gap-2">{names.map((name, i) => {
              const n = i + 1, on = n === step, ok = !!a && i < 4 && !!complete[i] && n < step;
              return <li key={n}><button type="button" className={`btn !px-3 !py-1.5 ${on ? "btn-primary" : ""}`} aria-current={on ? "step" : undefined} disabled={!a && n > 1} onClick={() => goTo(n)}>{ok ? <Check size={14} /> : <span>{n}.</span>}<span className={on ? "" : "max-sm:sr-only"}>{name}</span></button></li>;
            })}</ol>
          </nav>

          {step > 1 && error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
          {step === 1 && <FileStep analysis={a} busy={busy} error={error} onFile={(f) => void onFile(f)} />}
          {a && step === 2 && <ClientsStep a={a} choices={choices} states={clients} setClient={setClient} setRow={setRow} verified={clientsOk === P.clientSignature(clients)} onVerified={(v) => setClientsOk(v ? P.clientSignature(clients) : "")} onRefresh={() => void refresh()} refreshing={busy} />}
          {a && step === 3 && <PeopleStep a={a} choices={choices} states={employees} verified={peopleOk === P.employeeSignature(employees)} onVerified={(v) => setPeopleOk(v ? P.employeeSignature(employees) : "")} onRefresh={() => void refresh()} refreshing={busy}
            setEmployee={(name, id) => patch((c) => ({ employees: id ? { ...c.employees, [name]: id } : without(c.employees, name) }))} setService={(service, v) => patch((c) => ({ services: { ...c.services, [service]: v } }))} />}
          {a && step === 4 && <ChecksStep a={a} choices={choices} extra={extra} asked={asked} overDay={overDay} decide={decide} setIncludeBilled={(v) => patch(() => ({ includeBilled: v }))} loading={preview.isFetching} error={preview.error} />}
          {a && step === 5 && <ReviewStep key={planKey} a={a} preview={preview.data && preview.data.planKey === planKey ? preview.data.result : null} loading={preview.isFetching && !committing} error={preview.error} unfinished={unfinished} goTo={goTo} retry={() => void preview.refetch()} committing={committing} commitError={commitError} onCommit={() => void commit()} />}

          {a && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <button type="button" className="btn" disabled={step === 1} onClick={() => goTo(step - 1)}><ArrowLeft size={15} />{l("Précédent", "Back")}</button>
              {step < 5 && <div className="flex flex-wrap items-center justify-end gap-2">
                {!complete[step - 1] && <span className="text-xs text-warn">{l("Terminez cette étape pour continuer.", "Finish this step to go on.")}</span>}
                <button type="button" className="btn btn-primary" disabled={!complete[step - 1]} onClick={() => goTo(step + 1)}>{l("Suivant", "Next")}<ArrowRight size={15} /></button>
              </div>}
            </div>
          )}
        </>
      )}
    </>
  );
}
