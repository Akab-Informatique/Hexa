// Pure rules of the Excel time import screen: what was chosen, what still needs a person, what is sent to the server.
// Rule number one: only an exact or saved match is filled in by itself; everything else waits for a person.
import type { AnalyzeResult, ClientTarget, ImportPlan, ImportRow, NameMatch, Problem, RowIssue, ServiceMap } from "@hexa/shared/timeImport";

export type Decision = ImportPlan["rowDecisions"][string];
/** A row decision remembers what the person saw, so it is asked again if something new shows up. */
export interface Made { d: Decision; seen: RowIssue[]; ctx: string }

/** What the person chose. Prefilled matches are never stored here: they are derived from the analysis. */
export interface Choices {
  clients: Record<string, ClientTarget>;
  employees: Record<string, string>;
  services: Record<string, { title: string; taskType: "standard" | "impot" }>;
  rowClients: Record<string, ClientTarget>;
  decisions: Record<string, Made>;
  includeBilled: boolean;
}
export const emptyChoices = (): Choices => ({ clients: {}, employees: {}, services: {}, rowClients: {}, decisions: {}, includeBilled: false });

export type Extra = Record<string, { issues: RowIssue[]; detail?: string }>;

export const BLOCKING: RowIssue[] = ["no_hours", "no_client", "no_employee", "bad_date"];
const MAPPING_ISSUES: RowIssue[] = ["duplicate_in_portal", "tax_client_type"];

export const isBlocked = (r: ImportRow) => r.issues.some((i) => BLOCKING.includes(i));
export const isPrefilled = (m: NameMatch) => m.match === "exact" || m.match === "saved";

/** May this row end up in the portal (before looking at which client it goes to)? */
export function isCandidate(r: ImportRow, c: Choices): boolean {
  if (isBlocked(r) || r.issues.includes("already_imported")) return false;
  const d = c.decisions[r.row]?.d;
  if (d === "skip") return false;
  if (d === "import_billed") return c.includeBilled;
  if (d === "import_unbilled") return true;
  return r.state !== "billed" || c.includeBilled;
}

// ---------- Clients ----------
function prefillClient(a: AnalyzeResult, m: NameMatch): ClientTarget | null {
  if (!isPrefilled(m) || !m.targetId) return null;
  if (m.targetId === "internal" || m.targetId === "skip" || m.targetId === "per_row") return { kind: m.targetId };
  return a.clientOptions.some((o) => o.id === m.targetId) ? { kind: "client", id: m.targetId } : null;
}

export function clientTarget(a: AnalyzeResult, c: Choices, m: NameMatch): ClientTarget | null {
  const mine = c.clients[m.name];
  if (mine && (mine.kind !== "client" || a.clientOptions.some((o) => o.id === mine.id))) return mine;
  return prefillClient(a, m);
}

export const targetKey = (t: ClientTarget | null | undefined) => (!t ? "" : t.kind === "client" ? t.id : t.kind);

export const rowsByClient = (a: AnalyzeResult) => {
  const map = new Map<string, ImportRow[]>();
  for (const r of a.rows) { const list = map.get(r.client); if (list) list.push(r); else map.set(r.client, [r]); }
  return map;
};

export interface ClientState { m: NameMatch; rows: ImportRow[]; candidates: ImportRow[]; target: ClientTarget | null; required: boolean; done: boolean; missingRows: number }

export function clientStates(a: AnalyzeResult, c: Choices): ClientState[] {
  const by = rowsByClient(a);
  return a.clients.map((m) => {
    const rows = by.get(m.name) ?? [];
    const candidates = rows.filter((r) => isCandidate(r, c));
    const target = clientTarget(a, c, m);
    const missingRows = target?.kind === "per_row" ? candidates.filter((r) => !c.rowClients[r.row]).length : 0;
    return { m, rows, candidates, target, required: candidates.length > 0, done: !!target && missingRows === 0, missingRows };
  });
}

/** Changes when any prefilled name the person has to verify changes, so the checkbox has to be ticked again. */
export const clientSignature = (states: ClientState[]) => JSON.stringify(states.filter((s) => s.required && isPrefilled(s.m)).map((s) => [s.m.name, targetKey(s.target)]));

// ---------- Employees and services ----------
export function employeeTarget(a: AnalyzeResult, c: Choices, m: NameMatch): string | null {
  const known = (id: string | null | undefined) => (id && a.userOptions.some((u) => u.id === id) ? id : null);
  return known(c.employees[m.name]) ?? (isPrefilled(m) ? known(m.targetId) : null);
}

export interface EmployeeState { m: NameMatch; target: string | null; required: boolean }

/** Rows that will really be imported: a candidate whose client is not « do not import ». */
export function importedRows(a: AnalyzeResult, c: Choices): ImportRow[] {
  const targets = new Map(a.clients.map((m) => [m.name, clientTarget(a, c, m)]));
  return a.rows.filter((r) => {
    if (!isCandidate(r, c)) return false;
    const t = targets.get(r.client);
    return (t?.kind === "per_row" ? c.rowClients[r.row]?.kind : t?.kind) !== "skip";
  });
}

export function employeeStates(a: AnalyzeResult, c: Choices): EmployeeState[] {
  const used = new Set(importedRows(a, c).map((r) => r.employee));
  return a.employees.map((m) => ({ m, target: employeeTarget(a, c, m), required: used.has(m.name) }));
}
export const employeeSignature = (states: EmployeeState[]) => JSON.stringify(states.filter((s) => s.required && isPrefilled(s.m)).map((s) => [s.m.name, s.target]));

export const serviceOf = (c: Choices, s: ServiceMap): ServiceMap => ({ service: s.service, title: c.services[s.service]?.title ?? s.title, taskType: c.services[s.service]?.taskType ?? s.taskType });

export function untitledServices(a: AnalyzeResult, c: Choices): string[] {
  const used = new Set(importedRows(a, c).map((r) => r.service));
  return a.services.filter((s) => used.has(s.service) && !serviceOf(c, s).title.trim()).map((s) => s.service);
}

// ---------- Rows to decide ----------
export const issuesOf = (r: ImportRow, extra: Extra): RowIssue[] => {
  const more = extra[r.row]?.issues;
  return more?.length ? [...new Set([...r.issues, ...more])] : r.issues;
};

export function decisionContext(a: AnalyzeResult, c: Choices, r: ImportRow): string {
  const m = a.clients.find((x) => x.name === r.client);
  let t = m ? clientTarget(a, c, m) : null;
  if (t?.kind === "per_row") t = c.rowClients[r.row] ?? null;
  const e = a.employees.find((x) => x.name === r.employee);
  return `${targetKey(t)}|${e ? employeeTarget(a, c, e) ?? "" : ""}`;
}

export const allowedDecisions = (r: ImportRow): Decision[] => (isBlocked(r) ? ["skip"] : r.issues.includes("no_status") ? ["import_unbilled", "import_billed", "skip"] : ["import", "skip"]);

/** The decision that still holds: skipping always holds; importing only if nothing new appeared since. */
export function validDecision(a: AnalyzeResult, c: Choices, r: ImportRow, extra: Extra): Decision | null {
  const made = c.decisions[r.row];
  if (!made || !allowedDecisions(r).includes(made.d)) return null;
  if (made.d === "skip") return made.d;
  const issues = issuesOf(r, extra);
  if (issues.some((i) => !made.seen.includes(i))) return null;
  if (issues.some((i) => MAPPING_ISSUES.includes(i)) && made.ctx !== decisionContext(a, c, r)) return null;
  return made.d;
}

/** Rows whose client is « do not import »: the server leaves them out, so nothing is asked about them. */
export function skippedByTarget(a: AnalyzeResult, c: Choices): Set<number> {
  const targets = new Map(a.clients.map((m) => [m.name, clientTarget(a, c, m)]));
  return new Set(a.rows.filter((r) => { const t = targets.get(r.client); return (t?.kind === "per_row" ? c.rowClients[r.row]?.kind : t?.kind) === "skip"; }).map((r) => r.row));
}

/** Does this row wait for a decision? `asked` are rows the server itself says it needs a decision for. */
export function needsDecision(r: ImportRow, c: Choices, extra: Extra, asked: ReadonlySet<number>): boolean {
  if (r.issues.includes("already_imported")) return false;
  if (asked.has(r.row)) return true;
  return issuesOf(r, extra).length > 0 && (r.state !== "billed" || c.includeBilled);
}

export function pendingRows(a: AnalyzeResult, c: Choices, extra: Extra, asked: ReadonlySet<number>): ImportRow[] {
  const out = skippedByTarget(a, c);
  return a.rows.filter((r) => !out.has(r.row) && needsDecision(r, c, extra, asked) && !validDecision(a, c, r, extra));
}

// ---------- What is sent ----------
export function buildPlan(a: AnalyzeResult, c: Choices, extra: Extra): ImportPlan {
  const clients: ImportPlan["clients"] = {};
  const perRow = new Set<string>();
  for (const m of a.clients) {
    const t = clientTarget(a, c, m);
    if (!t) continue;
    clients[m.name] = t;
    if (t.kind === "per_row") perRow.add(m.name);
  }
  // Row choices only travel while their name is « line by line »: an old choice never wins silently.
  const rowClients: ImportPlan["rowClients"] = {};
  const rowDecisions: ImportPlan["rowDecisions"] = {};
  for (const r of a.rows) {
    const t = c.rowClients[r.row];
    if (t && perRow.has(r.client)) rowClients[r.row] = t;
    const d = validDecision(a, c, r, extra);
    if (d) rowDecisions[r.row] = d;
  }
  const employees: ImportPlan["employees"] = {};
  for (const m of a.employees) { const id = employeeTarget(a, c, m); if (id) employees[m.name] = id; }
  return { clients, employees, 
    // A blank title is left out: the server then reports it if a row needs that service.
    services: a.services.map((s) => { const x = serviceOf(c, s); return { service: x.service, title: x.title.trim(), taskType: x.taskType }; }).filter((s) => s.title), rowClients, rowDecisions, includeBilled: c.includeBilled };
}

/** Everything that can change which issues the server finds (decisions excluded). */
export const mappingKey = (p: ImportPlan) => JSON.stringify([p.clients, p.rowClients, p.employees, p.services, p.includeBilled]);

export const askedRows = (problems: Problem[] | undefined) => new Set((problems ?? []).filter((p) => p.code === "row_decision_needed").flatMap((p) => p.rows));

export const sumHours = (rows: ImportRow[]) => rows.reduce((n, r) => n + (r.hours ?? 0), 0);
export const sameHours = (x: number, y: number) => Math.abs(x - y) < 0.005;
