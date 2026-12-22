import { describe, expect, test } from "vitest";
import { strToU8, zipSync } from "fflate";
import { minutesOf, type ImportPlan } from "../packages/shared/src/timeImport.ts";
import { ImportError } from "../apps/instance/src/lib/billImport.ts";
import {
  billState, buildPreview, clientCandidates, defaultService, excelDate, matchName, parseTimeSheet, resolvePlan, userCandidates, type Context,
} from "../apps/instance/src/lib/timeImport.ts";

type Cell = string | number | null;
const HEAD: Cell[] = ["Dates", "Employé", "Clients", "Heures", "Services", "Commentaires", "Facturation"];
function xlsx(rows: Cell[][], head: Cell[] = HEAD, date1904 = false): Uint8Array {
  const xml = [head, ...rows].map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === "") return "";
    const ref = `${String.fromCharCode(65 + ci)}${ri + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v.replace(/&/g, "&amp;")}</t></is></c>`;
  }).join("")}</row>`).join("");
  return zipSync({
    "xl/workbook.xml": strToU8(`<workbook>${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets/></workbook>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${xml}</sheetData></worksheet>`),
  });
}

const D = 45663; // 2025-01-06
const row = (o: { date?: Cell; emp?: Cell; client?: Cell; h?: Cell; service?: Cell; comment?: Cell; status?: Cell } = {}): Cell[] =>
  [o.date ?? D, o.emp === undefined ? "Zoé Test" : o.emp, o.client === undefined ? "Atelier Fictif inc." : o.client, o.h === undefined ? 1 : o.h, o.service ?? "Salaires", o.comment ?? null, o.status === undefined ? "Pas facturé" : o.status];

const U = "11111111-1111-4111-8111-111111111111", C1 = "22222222-2222-4222-8222-222222222222", C2 = "33333333-3333-4333-8333-333333333333";
const ctx = (over: Partial<Context> = {}): Context => ({
  clients: [{ id: C1, name: "Atelier Fictif", clientType: "business", status: "active" }, { id: C2, name: "Personne Inventée", clientType: "individual", status: "active" }],
  users: [{ id: U, name: "Zoé Test", active: true }], imported: new Map(), portal: [], ...over,
});
const plan = (over: Partial<ImportPlan> = {}): ImportPlan => ({
  clients: { "Atelier Fictif inc.": { kind: "client", id: C1 } }, employees: { "Zoé Test": U },
  services: [{ service: "Salaires", title: "Salaires", taskType: "standard" }], rowClients: {}, rowDecisions: {}, includeBilled: false, ...over,
});
const codes = (r: ReturnType<typeof resolvePlan>) => r.problems.map((p) => p.code);

describe("parsing", () => {
  test("columns are found by header, in any order, singular or plural", () => {
    const p = parseTimeSheet(xlsx([["Salaires", "Zoé Test", D, "Atelier Fictif", 2, "Fait", "x"]], ["Service", "Employés", "Date", "Client", "Heure", "Facturation", "Commentaire"]));
    expect(p.rows[0]).toMatchObject({ date: "2025-01-06", employee: "Zoé Test", client: "Atelier Fictif", hours: 2, comment: "x", state: "billed" });
    expect(() => parseTimeSheet(xlsx([row()], HEAD.slice(0, 6)))).toThrow(new ImportError("time_import_headers"));
  });
  test("serial dates (1900 and 1904), ISO text, bad dates", () => {
    expect(excelDate("45663")).toBe("2025-01-06");
    expect(excelDate("45663.75")).toBe("2025-01-06");
    expect(excelDate("2025-01-06")).toBe("2025-01-06");
    expect(excelDate("2025-02-30")).toBeNull();
    expect(excelDate("6 janvier")).toBeNull();
    expect(excelDate("3")).toBeNull();
    expect(parseTimeSheet(xlsx([row({ date: D - 1462 })], HEAD, true)).rows[0]!.date).toBe("2025-01-06");
  });
  test("float noise is rounded and whole minutes come out", () => {
    const p = parseTimeSheet(xlsx([row({ h: 0.9159999999999999 }), row({ h: 0.167 }), row({ h: 0.083 })]));
    expect(p.rows.map((r) => r.hours)).toEqual([0.916, 0.167, 0.083]);
    expect(p.rows.map((r) => minutesOf(r.hours!))).toEqual([55, 10, 5]);
  });
  test("billing status: not billed wins, anything unclear is unknown", () => {
    for (const s of ["Fait", "fait", "facturé", "FACTURÉE"]) expect(billState(s)).toBe("billed");
    for (const s of ["Pas facturé", "pas factures", "non facturé", "Pas encore facturé", "à facturer"]) expect(billState(s)).toBe("unbilled");
    for (const s of ["", "?", "non facturable", "pas sûr si facturé", "à vérifier, fait"]) expect(billState(s)).toBe("unknown");
  });
  test("empty and total rows are ignored, the first total is the file's", () => {
    const p = parseTimeSheet(xlsx([row({ h: 1.5 }), row({ h: 2 }), [D, null, null, null, null, null, null], [null, null, null, 3.5], [null, null, null, -1, "Ajustement"], [null, null, null, 2.5, "TOTAL"]]));
    expect(p.rows).toHaveLength(2);
    expect(p.ignoredRows.map((r) => r.reason)).toEqual(["empty", "total", "total", "total"]);
    expect([p.totalHours, p.fileTotalHours]).toEqual([3.5, 3.5]);
  });
  test("rows with real content stay, with their blocking issue", () => {
    const p = parseTimeSheet(xlsx([row({ client: null }), row({ emp: null }), row({ h: null }), row({ date: "hier" }), row({ emp: null, client: null, h: 2 }), row({ h: 13 }), row({ status: null })]));
    expect(p.rows.map((r) => r.issues)).toEqual([["no_client"], ["no_employee"], ["no_hours"], ["bad_date"], ["no_client", "no_employee"], ["hours_high"], ["no_status"]]);
  });
});

describe("fingerprint", () => {
  test("ordinal among identical rows, independent of the status; duplicates need the same comment and service", () => {
    const p = parseTimeSheet(xlsx([row({ h: 0.083, comment: "a" }), row({ h: 0.083, comment: "b" }), row({ h: 0.083, comment: "a" }), row({ h: 0.083, comment: "a", service: "T2" })]));
    expect(new Set(p.rows.map((r) => r.fingerprint)).size).toBe(4);
    expect(p.rows.map((r) => r.issues.includes("duplicate_in_file"))).toEqual([false, false, true, false]);
    const q = parseTimeSheet(xlsx([row({ h: 0.083, comment: "  A ", status: "Fait" })]));
    expect(q.rows[0]!.fingerprint).toBe(p.rows[0]!.fingerprint);
  });
});

describe("name matching", () => {
  const clients = clientCandidates(ctx().clients);
  test("exact, suggested, none", () => {
    expect(matchName("ATELIER FICTIF INC", clients, undefined)).toMatchObject({ match: "exact", targetId: C1 });
    const s = matchName("Atelier Fictiv", clients, undefined);
    expect(s).toMatchObject({ match: "suggested", targetId: null });
    expect(s.suggestions[0]!.id).toBe(C1);
    expect(matchName("Zzz Qqq", clients, undefined)).toMatchObject({ match: "none", targetId: null, suggestions: [] });
  });
  test("saved choices, when the target still exists", () => {
    expect(matchName("AF", clients, C1)).toMatchObject({ match: "saved", targetId: C1 });
    expect(matchName("AF", clients, "gone").targetId).toBeNull();
    expect(matchName("Atelier Fictif", clients, C2)).toMatchObject({ match: "saved", targetId: C2 });
  });
  test("two clients with the same key are never exact", () => {
    const two = clientCandidates([...ctx().clients, { id: "x", name: "Atelier Fictif ltée", clientType: "business", status: "inactive" }]);
    expect(matchName("Atelier Fictif", two, undefined)).toMatchObject({ match: "suggested", targetId: null });
  });
  test("a first name, with or without initial, is only a suggestion", () => {
    const users = userCandidates([{ id: U, name: "Zoé Testard", active: true }]);
    for (const n of ["Zoé", "Zoé T"]) {
      const m = matchName(n, users, undefined);
      expect(m).toMatchObject({ match: "suggested", targetId: null });
      expect(m.suggestions[0]!.id).toBe(U);
    }
    expect(matchName("zoe testard", users, undefined).match).toBe("exact");
  });
  test("default services", () => {
    expect(defaultService("Impôts Particulier")).toMatchObject({ title: "Impôts des particuliers", taskType: "impot" });
    expect(defaultService("T2").taskType).toBe("impot");
    expect(defaultService("Tenue Livres").title).toBe("Tenue de livres");
    expect(defaultService("Autre chose")).toEqual({ service: "Autre chose", title: "Autre chose", taskType: "standard" });
  });
});

describe("plan resolution", () => {
  const run = (rows: Cell[][], p: ImportPlan = plan(), c: Context = ctx()) => resolvePlan(parseTimeSheet(xlsx(rows)), p, c);
  const rates = new Map([[C1, { rate: 90, source: "client" }], [C2, { rate: 75, source: "default" }]]);

  test("groups balance with the file", () => {
    const res = run([row({ h: 1.5 }), row({ h: 2, status: "Fait" }), row({ h: 0.25, client: "Bureau" }), row({ h: 3, client: "Rien" }), row({ h: null })],
      plan({ clients: { "Atelier Fictif inc.": { kind: "client", id: C1 }, Bureau: { kind: "internal" }, Rien: { kind: "skip" } }, rowDecisions: { "6": "skip" } }));
    const v = buildPreview(res, ctx().clients, rates);
    expect(v).toMatchObject({ ready: true, balanced: true });
    expect(v.toBill).toMatchObject({ rows: 1, excelHours: 1.5, portalHours: 1.5, amount: 135 });
    expect(v.internal).toEqual({ rows: 1, hours: 0.25 });
    expect(v.history.rows).toBe(0);
    expect(v.skipped.list.map((s) => s.reason)).toEqual(["billed", "client_skipped", "skipped"]);
    expect(v.skipped.hours).toBe(5);
  });
  test("billed rows kept as history are never billable", () => {
    const res = run([row({ status: "Fait" })], plan({ includeBilled: true }));
    expect(res.entries[0]).toMatchObject({ group: "history", billable: false });
    expect(res.problems).toEqual([]);
  });
  test("unresolved names block", () => {
    const res = run([row(), row({ client: "Inconnu", emp: "Qui", service: "Mystère" })], plan());
    expect(codes(res).sort()).toEqual(["client_unresolved", "employee_unresolved", "service_unresolved"]);
    expect(buildPreview(res, ctx().clients, rates)).toMatchObject({ ready: false, balanced: true });
    expect(codes(run([row()], plan({ clients: { "Atelier Fictif inc.": { kind: "client", id: U } } })))).toEqual(["target_missing"]);
  });
  test("per_row needs a client on each row", () => {
    const rows = [row({ client: "impôt" }), row({ client: "impôt", comment: "b" })];
    const p = plan({ clients: { "impôt": { kind: "per_row" } }, rowClients: { "2": { kind: "client", id: C2 } } });
    const res = run(rows, p);
    expect(res.problems).toEqual([{ code: "row_client_unresolved", name: "impôt", rows: [3] }]);
    expect(res.aliases.filter((a) => a.kind === "client")).toEqual([]);
    expect(run(rows, { ...p, rowClients: { ...p.rowClients, "3": { kind: "internal" } } }).problems).toEqual([]);
  });
  test("blocking issues only allow skip; other issues need the matching decision", () => {
    expect(codes(run([row({ h: null })]))).toEqual(["row_decision_needed"]);
    expect(codes(run([row({ h: null })], plan({ rowDecisions: { "2": "import" } })))).toEqual(["row_decision_needed"]);
    expect(codes(run([row({ h: null })], plan({ rowDecisions: { "2": "skip" } })))).toEqual([]);
    expect(codes(run([row({ status: null })], plan({ rowDecisions: { "2": "import" } })))).toEqual(["row_decision_needed"]);
    expect(run([row({ status: null })], plan({ rowDecisions: { "2": "import_unbilled" } })).entries).toHaveLength(1);
    expect(run([row({ status: null })], plan({ rowDecisions: { "2": "import_billed" } })).skipped[0]!.reason).toBe("billed");
    expect(codes(run([row()], plan({ rowDecisions: { "2": "import_billed" } })))).toEqual(["row_decision_needed"]);
  });
  test("already imported is skipped without a decision", () => {
    const parsed = parseTimeSheet(xlsx([row()]));
    const res = resolvePlan(parsed, plan(), ctx({ imported: new Map([[parsed.rows[0]!.fingerprint, "e1"]]), portal: [{ id: "e1", userId: U, date: "2025-01-06", clientId: C1, minutes: 60 }] }));
    expect(res.problems).toEqual([]);
    expect(res.skipped).toEqual([{ row: 2, reason: "already_imported", hours: 1 }]);
  });
  test("portal duplicate, tax client type and a day over 24 h", () => {
    const portal = [{ id: "m1", userId: U, date: "2025-01-06", clientId: C1, minutes: 60 }];
    const dup = run([row()], plan(), ctx({ portal }));
    expect(dup.rowIssues).toMatchObject([{ row: 2, issues: ["duplicate_in_portal"] }]);
    expect(codes(dup)).toEqual(["row_decision_needed"]);
    expect(run([row()], plan({ rowDecisions: { "2": "import" } }), ctx({ portal })).entries).toHaveLength(1);
    const tax = run([row({ service: "Impôts Particulier" })], plan({ services: [defaultService("Impôts Particulier")] }));
    expect(tax.rowIssues[0]!.issues).toEqual(["tax_client_type"]);
    const long = run([row({ h: 1 })], plan(), ctx({ portal: [{ id: "m2", userId: U, date: "2025-01-06", clientId: null, minutes: 1400 }] }));
    expect(long.problems).toEqual([{ code: "day_over_24h", name: "Zoé Test 2025-01-06", rows: [2] }]);
  });
});

describe("suggested names", () => {
  test("a usual abbreviation helps the suggestion but is never chosen alone", () => {
    const m = matchName("Const.XYZ", clientCandidates([{ id: "a", name: "Construction XYZ Nord", clientType: "business", status: "active" }]), undefined);
    expect(m.match).toBe("suggested");
    expect(m.targetId).toBeNull();
    expect(m.suggestions[0]?.id).toBe("a");
  });
});
