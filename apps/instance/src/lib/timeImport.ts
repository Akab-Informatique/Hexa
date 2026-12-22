// Excel import of the firm's time sheet: parsing, name matching, plan resolution and balancing. Pure (no database), so it is unit tested.
// Rule of the whole feature: nothing is guessed silently. Only an exact or a previously saved name is preselected.
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { minutesOf, nameKey } from "@hexa/shared/timeImport";
import type {
  AnalyzeResult, BillState, ClientOption, ClientPreview, ClientTarget, ImportPlan, ImportRow, NameMatch, PreviewResult, Problem, RowIssue, ServiceMap, UserOption,
} from "@hexa/shared/timeImport";
import { ImportError, readFirstSheet } from "./billImport.ts";
import { DAY_CAP_MINUTES, addDaysISO, isRealDate } from "./timesheetPayroll.ts";
import { billedHours } from "./timeBilling.ts";

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
const round2 = (n: number) => Math.round(n * 100 + 1e-7) / 100;
const sum = (xs: (number | null)[]) => round4(xs.reduce<number>((a, b) => a + (b ?? 0), 0));
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const comparable = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export const BLOCKING: readonly RowIssue[] = ["no_hours", "no_client", "no_employee", "bad_date"];

// ------------------------------------------------------------------ Parsing
export interface ParsedRow extends ImportRow { fingerprint: string }
export interface Parsed { sha256: string; rows: ParsedRow[]; ignoredRows: AnalyzeResult["ignoredRows"]; totalHours: number; fileTotalHours: number | null }

const HEADERS = { date: "date", employee: "employe", client: "client", hours: "heure", service: "service", comment: "commentaire", status: "facturation" } as const;
type Field = keyof typeof HEADERS;
const singular = (s: string) => nameKey(s).replace(/s$/, "");

function date1904(data: Uint8Array): boolean {
  const f = unzipSync(data, { filter: (x) => x.name === "xl/workbook.xml" && x.originalSize < 4 * 1024 * 1024 })["xl/workbook.xml"];
  return f ? /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(1|true)"/.test(new TextDecoder().decode(f)) : false;
}

/** An Excel serial or ISO text to YYYY-MM-DD; null when it is neither, or outside 2000..2100. */
export function excelDate(v: string, is1904 = false): string | null {
  let iso: string | null = null;
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Math.floor(Number(v));
    if (n > 0 && n < 100000) iso = addDaysISO(is1904 ? "1904-01-01" : "1899-12-30", n);
  } else {
    const m = /^(\d{4}-\d{2}-\d{2})([T ].*)?$/.exec(v);
    if (m && isRealDate(m[1]!)) iso = m[1]!;
  }
  return iso && iso >= "2000-01-01" && iso <= "2100-12-31" ? iso : null;
}

const parseNumber = (v: string): number | null => (/^-?(\d+([.,]\d*)?|[.,]\d+)([eE]-?\d+)?$/.test(v) ? round4(Number(v.replace(",", "."))) : null);

export function billState(text: string): BillState {
  const k = nameKey(text);
  if (/^(pas|non)( encore)? facturee?s?$/.test(k) || k === "a facturer") return "unbilled";
  if (/^(fait|facturee?s?)$/.test(k)) return "billed";
  return "unknown";
}

export function parseTimeSheet(data: Uint8Array): Parsed {
  const grid = readFirstSheet(data, { strictRows: true });
  const is1904 = date1904(data);
  const cols = {} as Record<Field, number>;
  for (const [col, h] of [...(grid.get(1) ?? [])].sort((a, b) => a[0] - b[0])) {
    for (const [field, name] of Object.entries(HEADERS) as [Field, string][]) {
      if (!cols[field] && singular(h) === name) cols[field] = col;
    }
  }
  if (Object.keys(HEADERS).some((f) => !cols[f as Field])) throw new ImportError("time_import_headers");

  const rows: ParsedRow[] = [];
  const ignoredRows: Parsed["ignoredRows"] = [];
  let fileTotalHours: number | null = null;
  const ordinals = new Map<string, number>();
  for (const n of [...grid.keys()].filter((r) => r > 1).sort((a, b) => a - b)) {
    const cells = grid.get(n)!;
    const get = (f: Field) => cells.get(cols[f]) ?? "";
    const dateRaw = get("date"), employee = get("employee"), client = get("client"), hoursRaw = get("hours"), service = get("service"), comment = get("comment"), statusText = get("status");
    const num = parseNumber(hoursRaw);
    const text = [...cells.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v).join(" | ").slice(0, 200);
    if (!client && !employee) {
      const label = /total|ajustement/i.test(`${service} ${comment}`);
      const content = !label && Boolean(service || comment);
      if ((!hoursRaw || num === 0) && !content) { ignoredRows.push({ row: n, reason: "empty", text }); continue; }
      // A dated line with a service or a comment is work that lost its names, not a total: a person must see it.
      if (num !== null && num !== 0 && !(dateRaw && content)) {
        ignoredRows.push({ row: n, reason: "total", text });
        fileTotalHours ??= num;
        continue;
      }
    }
    const date = excelDate(dateRaw, is1904);
    const hours = num !== null && num > 0 ? num : null;
    const state = billState(statusText);
    const issues: RowIssue[] = [];
    if (hours === null) issues.push("no_hours");
    if (!nameKey(client)) issues.push("no_client");
    if (!nameKey(employee)) issues.push("no_employee");
    if (!date) issues.push("bad_date");
    if (state === "unknown") issues.push("no_status");
    if (hours !== null && hours > 12) issues.push("hours_high");
    // Same date, employee, client, hours, service and comment. The billing status is deliberately not part of it.
    const key = JSON.stringify([date ?? dateRaw, nameKey(employee), nameKey(client), hours ?? hoursRaw, nameKey(service), comparable(comment)]);
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    if (ordinal > 0 && hours !== null) issues.push("duplicate_in_file");
    const fingerprint = createHash("sha256").update(`${key}#${ordinal}`).digest("hex");
    rows.push({ row: n, date, employee, client, hours, service, comment, statusText, state, issues, fingerprint });
  }
  if (!rows.length) throw new ImportError("time_import_empty");
  return { sha256: createHash("sha256").update(data).digest("hex"), rows, ignoredRows, totalHours: sum(rows.map((r) => r.hours)), fileTotalHours };
}

// ------------------------------------------------------------------ Services
const SERVICE_DEFAULTS: Record<string, Omit<ServiceMap, "service">> = {
  "tenue livres": { title: "Tenue de livres", taskType: "standard" },
  "tenue de livres": { title: "Tenue de livres", taskType: "standard" },
  salaires: { title: "Salaires", taskType: "standard" },
  administration: { title: "Administration", taskType: "standard" },
  "fin d annee": { title: "Fin d'année", taskType: "standard" },
  "impots particulier": { title: "Impôts des particuliers", taskType: "impot" },
  t2: { title: "Impôt des sociétés (T2)", taskType: "impot" },
};
export const defaultService = (service: string): ServiceMap => ({ service, ...(own(SERVICE_DEFAULTS, nameKey(service)) ?? { title: service.slice(0, 200) || "Temps de travail", taskType: "standard" as const }) });

// ------------------------------------------------------------------ Name matching
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** Usual abbreviations written in full. Suggestions only: an exact match never uses this. */
const ABBREVIATIONS: Record<string, string> = { const: "construction", constr: "construction", constructions: "construction", ent: "entreprise", entreprises: "entreprise", gestions: "gestion", transp: "transport", serv: "service", services: "service", st: "saint", ste: "sainte" };
const expand = (key: string) => key.split(" ").map((w) => own(ABBREVIATIONS, w) ?? w).join(" ");

/** 0..1 between two name keys: shared words and edit distance, the better of the two. */
export function similarity(rawA: string, rawB: string): number {
  const a = expand(rawA), b = expand(rawB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const x = new Set(a.split(" ")), y = new Set(b.split(" "));
  const common = [...x].filter((t) => y.has(t)).length;
  const dice = (2 * common) / (x.size + y.size);
  const contained = common === Math.min(x.size, y.size) ? 0.7 : 0;
  const edit = 1 - distance(a.slice(0, 80), b.slice(0, 80)) / Math.max(Math.min(a.length, 80), Math.min(b.length, 80));
  return Math.max(dice, contained, edit);
}

const MIN_SCORE = 0.5;
export interface Candidate { id: string; name: string; keys: string[] /* every key an exact match may use */; partial?: string[] /* suggestion only */ }
export const clientCandidates = (cs: (ClientOption & { legalName?: string | null })[]): Candidate[] =>
  cs.map((c) => ({ id: c.id, name: c.name, keys: [...new Set([nameKey(c.name), nameKey(c.legalName ?? "")].filter(Boolean))] }));
export function userCandidates(us: UserOption[]): Candidate[] {
  return us.map((u) => {
    const parts = nameKey(u.name).split(" ");
    const partial = parts.length > 1 ? [parts[0]!, `${parts[0]} ${parts[parts.length - 1]![0]}`] : [];
    return { id: u.id, name: u.name, keys: [nameKey(u.name)].filter(Boolean), partial };
  });
}

export function matchName(name: string, candidates: Candidate[], saved: string | undefined): Pick<NameMatch, "match" | "targetId" | "suggestions"> {
  const key = nameKey(name);
  const exact = key ? candidates.filter((c) => c.keys.includes(key)) : [];
  const suggestions = candidates
    .map((c) => ({ id: c.id, name: c.name, score: round2(Math.max(0, ...c.keys.map((k) => similarity(key, k)), c.partial?.includes(key) ? 0.9 : 0)) }))
    .filter((s) => s.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "fr"))
    .slice(0, 5);
  const savedOk = saved !== undefined && candidates.some((c) => c.id === saved);
  if (exact.length === 1 && (!savedOk || saved === exact[0]!.id)) return { match: "exact", targetId: exact[0]!.id, suggestions };
  if (savedOk) return { match: "saved", targetId: saved!, suggestions };
  return { match: suggestions.length ? "suggested" : "none", targetId: null, suggestions };
}

export function nameMatches(rows: ImportRow[], field: "client" | "employee", candidates: Candidate[], aliases: Map<string, string>): NameMatch[] {
  const groups = new Map<string, ImportRow[]>();
  for (const r of rows) if (r[field]) (groups.get(r[field]) ?? groups.set(r[field], []).get(r[field])!).push(r);
  return [...groups].map(([name, g]) => {
    const unbilled = g.filter((r) => r.state === "unbilled");
    return { name, rows: g.length, hours: sum(g.map((r) => r.hours)), unbilledRows: unbilled.length, unbilledHours: sum(unbilled.map((r) => r.hours)), ...matchName(name, candidates, aliases.get(nameKey(name))) };
  }).sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

// ------------------------------------------------------------------ Plan resolution
export interface PortalEntry { id: string; userId: string; date: string; clientId: string | null; minutes: number }
export interface Context {
  clients: ClientOption[]; users: UserOption[];
  /** Fingerprints held by active imports, with the entry each one made. */
  imported: Map<string, string>;
  portal: PortalEntry[];
}
export interface ResolvedEntry {
  row: number; fingerprint: string; userId: string; date: string; clientId: string | null; clientFileName: string; minutes: number; excelHours: number;
  description: string; billable: boolean; title: string; taskType: "standard" | "impot"; group: "toBill" | "history" | "internal";
}
export interface Resolution {
  entries: ResolvedEntry[];
  problems: Problem[];
  rowIssues: PreviewResult["rowIssues"];
  skipped: { row: number; reason: string; hours: number }[];
  aliases: { kind: "client" | "employee"; nameKey: string; targetId: string }[];
  balanced: boolean;
}

/** The one place a plan becomes the list of entries to create: preview and commit both use it. */
export function resolvePlan(parsed: Parsed, plan: ImportPlan, ctx: Context): Resolution {
  const clients = new Map(ctx.clients.map((c) => [c.id, c]));
  const users = new Map(ctx.users.map((u) => [u.id, u]));
  const services = new Map(plan.services.map((s) => [s.service, s]));
  const claimed = new Set(parsed.rows.map((r) => ctx.imported.get(r.fingerprint)).filter(Boolean));
  const portal = new Map<string, number>(), dayMinutes = new Map<string, number>();
  for (const e of ctx.portal) {
    dayMinutes.set(`${e.userId}|${e.date}`, (dayMinutes.get(`${e.userId}|${e.date}`) ?? 0) + e.minutes);
    if (!claimed.has(e.id)) portal.set(`${e.userId}|${e.date}|${e.clientId}|${e.minutes}`, (portal.get(`${e.userId}|${e.date}|${e.clientId}|${e.minutes}`) ?? 0) + 1);
  }

  const entries: ResolvedEntry[] = [];
  const rowIssues: Resolution["rowIssues"] = [];
  const skipped: Resolution["skipped"] = [];
  const problems = new Map<string, Problem>();
  const problem = (code: Problem["code"], row: number, name?: string) => {
    const key = `${code}\u0000${name ?? ""}`;
    (problems.get(key) ?? problems.set(key, { code, ...(name !== undefined ? { name } : {}), rows: [] }).get(key)!).rows.push(row);
  };
  const aliases = new Map<string, Resolution["aliases"][number] | null>();
  const alias = (kind: "client" | "employee", name: string, targetId: string) => {
    const k = nameKey(name);
    if (!k) return;
    const id = `${kind}|${k}`, cur = aliases.get(id);
    if (cur === undefined) aliases.set(id, { kind, nameKey: k, targetId });
    else if (cur && cur.targetId !== targetId) aliases.set(id, null); // two spellings chosen differently: remember neither
  };

  for (const r of parsed.rows) {
    const skip = (reason: string) => skipped.push({ row: r.row, reason, hours: r.hours ?? 0 });
    if (ctx.imported.has(r.fingerprint)) { rowIssues.push({ row: r.row, issues: ["already_imported"] }); skip("already_imported"); continue; }
    const decision = own(plan.rowDecisions, String(r.row));
    if (decision === "skip") { skip("skipped"); continue; }
    const billed = r.state === "billed" || (r.state === "unknown" && decision === "import_billed");
    if (billed && !plan.includeBilled) { skip("billed"); continue; }
    const rowTarget = own(plan.rowClients, String(r.row));
    const nameTarget = own(plan.clients, r.client);
    const target: ClientTarget | undefined = rowTarget ?? nameTarget;
    if (target?.kind === "skip") { skip("client_skipped"); continue; }
    if (r.issues.some((i) => BLOCKING.includes(i))) { problem("row_decision_needed", r.row); skip("decision_needed"); continue; }

    let unresolved = false;
    const fail = (code: Problem["code"], name: string) => { problem(code, r.row, name); unresolved = true; };
    let clientId: string | null = null;
    let internal = false;
    if (!target || target.kind === "per_row") fail(!target ? "client_unresolved" : "row_client_unresolved", r.client);
    else if (target.kind === "internal") internal = true;
    else if (target.kind === "client") {
      if (!clients.has(target.id)) fail("target_missing", r.client);
      else { clientId = target.id; if (!rowTarget) alias("client", r.client, target.id); }
    }
    const userId = own(plan.employees, r.employee);
    if (!userId) fail("employee_unresolved", r.employee);
    else if (!users.has(userId)) fail("target_missing", r.employee);
    else alias("employee", r.employee, userId);
    const service = services.get(r.service);
    if (!service || !service.title.trim()) fail("service_unresolved", r.service);
    if (unresolved) { skip("unresolved"); continue; }

    const minutes = Math.max(1, minutesOf(r.hours!));
    const found: RowIssue[] = [];
    const count = portal.get(`${userId}|${r.date}|${clientId}|${minutes}`);
    if (count) found.push("duplicate_in_portal");
    if (service!.taskType === "impot" && /particulier/.test(nameKey(service!.title)) && clientId && clients.get(clientId)!.clientType === "business") found.push("tax_client_type");
    if (found.length) rowIssues.push({ row: r.row, issues: found, ...(count ? { detail: `${count} entrée(s) déjà au portail : même employé, date, client et ${minutes} min` } : {}) });

    const needs = [...r.issues, ...found];
    const statusChoice = decision === "import_unbilled" ? "unbilled" : decision === "import_billed" ? "billed" : null;
    // A decision that contradicts the file's own status is never applied silently.
    const answered = r.state === "unknown" ? statusChoice !== null : statusChoice ? statusChoice === r.state : !needs.length || decision === "import";
    if (!answered) { problem("row_decision_needed", r.row); skip("decision_needed"); continue; }

    const group = internal ? "internal" : billed ? "history" : "toBill";
    entries.push({
      row: r.row, fingerprint: r.fingerprint, userId: userId!, date: r.date!, clientId, clientFileName: r.client, minutes, excelHours: r.hours!,
      description: (r.comment || service!.title).slice(0, 1000), billable: group === "toBill", title: service!.title.trim().slice(0, 200), taskType: service!.taskType, group,
    });
  }

  const byDay = new Map<string, ResolvedEntry[]>();
  for (const e of entries) (byDay.get(`${e.userId}|${e.date}`) ?? byDay.set(`${e.userId}|${e.date}`, []).get(`${e.userId}|${e.date}`)!).push(e);
  for (const [key, list] of byDay) {
    if ((dayMinutes.get(key) ?? 0) + list.reduce((a, e) => a + e.minutes, 0) <= DAY_CAP_MINUTES) continue;
    for (const e of list) problem("day_over_24h", e.row, `${users.get(e.userId)!.name} ${e.date}`);
  }

  const handled = [...entries.map((e) => e.row), ...skipped.map((s) => s.row)];
  const balanced = handled.length === parsed.rows.length && new Set(handled).size === parsed.rows.length
    && Math.abs(sum([...entries.map((e) => e.excelHours), ...skipped.map((s) => s.hours)]) - parsed.totalHours) < 1e-6;
  return { entries, problems: [...problems.values()], rowIssues, skipped, aliases: [...aliases.values()].filter((a) => a !== null), balanced };
}

export function buildPreview(res: Resolution, clients: ClientOption[], rates: Map<string, { rate: number; source: string }>): PreviewResult {
  const names = new Map(clients.map((c) => [c.id, c.name]));
  const byClient = new Map<string, ResolvedEntry[]>();
  for (const e of res.entries) if (e.group === "toBill") (byClient.get(e.clientId!) ?? byClient.set(e.clientId!, []).get(e.clientId!)!).push(e);
  const list: ClientPreview[] = [...byClient].map(([clientId, es]) => {
    const { rate, source } = rates.get(clientId)!;
    const portalHours = round2(es.reduce((a, e) => a + billedHours(e.minutes, null), 0));
    return {
      clientId, clientName: names.get(clientId)!, fileNames: [...new Set(es.map((e) => e.clientFileName))], rows: es.length,
      excelHours: sum(es.map((e) => e.excelHours)), portalHours, rates: [{ rate, source, hours: portalHours }], amount: round2(portalHours * rate),
    };
  }).sort((a, b) => a.clientName.localeCompare(b.clientName, "fr"));
  const group = (g: ResolvedEntry["group"]) => res.entries.filter((e) => e.group === g);
  return {
    ready: !res.problems.length && res.balanced, problems: res.problems, rowIssues: res.rowIssues,
    toBill: {
      rows: group("toBill").length, excelHours: sum(group("toBill").map((e) => e.excelHours)), portalHours: round2(list.reduce((a, c) => a + c.portalHours, 0)),
      amount: round2(list.reduce((a, c) => a + c.amount, 0)), clients: list,
    },
    history: { rows: group("history").length, hours: sum(group("history").map((e) => e.excelHours)) },
    internal: { rows: group("internal").length, hours: sum(group("internal").map((e) => e.excelHours)) },
    skipped: { rows: res.skipped.length, hours: sum(res.skipped.map((s) => s.hours)), list: res.skipped.map((s) => ({ row: s.row, reason: s.reason })) },
    balanced: res.balanced,
  };
}
