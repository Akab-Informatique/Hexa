import { unzipSync } from "fflate";
import type pg from "pg";

// Excel import of a client's chart (centres x accounts). Generic on purpose, matched to the description we have:
//   - one header row (default row 5) holds the centres as "code – name" or "code name" cells;
//   - column B holds the accounts as "number description" (or column A the number and B the description when A is a number);
//   - a non-empty cell at account x centre means the account is allowed for that centre;
//   - a column whose header contains "fournisseur" gives the suggested vendor, one containing "consigne" or "note" the internal note.
// The file is parsed here with fflate (an .xlsx is a zip of XML files); nothing in it is ever executed or interpreted beyond reading text.

export const MAX_XLSX_BYTES = 5 * 1024 * 1024;
const MAX_UNZIPPED = 40 * 1024 * 1024; // a zip bomb is refused before it is inflated
const MAX_CENTRES = 500, MAX_ACCOUNTS = 5000;

export interface ParsedChart {
  centres: { code: string; name: string }[];
  accounts: { number: string; description: string; internalNote: string | null }[];
  links: { centreCode: string; accountNumber: string; suggestedVendor: string | null }[];
  warnings: string[];
}
export class ImportError extends Error { constructor(public code: string) { super(code); } }

/** Zip files start with "PK\x03\x04". */
export const looksLikeZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

const decode = (s: string) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
  if (e === "amp") return "&"; if (e === "lt") return "<"; if (e === "gt") return ">"; if (e === "quot") return '"'; if (e === "apos") return "'";
  const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
});
const text = (u: Uint8Array | undefined) => (u ? new TextDecoder("utf-8").decode(u) : "");
const tValue = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join("");

/** "B" -> 2, "AA" -> 27 (1-based). */
const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

/** Cells of the first worksheet as Map<row, Map<col, text>> (1-based). */
export function readFirstSheet(data: Uint8Array, opts: { strictRows?: boolean } = {}): Map<number, Map<number, string>> {
  if (!looksLikeZip(data)) throw new ImportError("not_xlsx");
  let files: Record<string, Uint8Array>;
  try {
    let total = 0;
    files = unzipSync(data, { filter: (f) => { total += f.originalSize; if (total > MAX_UNZIPPED) throw new ImportError("xlsx_too_large"); return /^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(f.name); } });
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError("not_xlsx");
  }
  const shared = [...text(files["xl/sharedStrings.xml"]).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => tValue(m[1]!));
  // First sheet of the workbook, through its relationship; sheet1.xml as a fallback.
  let target = "xl/worksheets/sheet1.xml";
  const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(text(files["xl/workbook.xml"]))?.[1];
  if (rid) {
    for (const m of text(files["xl/_rels/workbook.xml.rels"]).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      if (new RegExp(`\\bId="${rid}"`).test(m[1]!)) {
        const t = /\bTarget="([^"]+)"/.exec(m[1]!)?.[1];
        if (t) target = t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
      }
    }
  }
  const sheet = files[target] ?? files["xl/worksheets/sheet1.xml"];
  if (!sheet) throw new ImportError("no_sheet");
  const grid = new Map<number, Map<number, string>>();
  for (const cm of text(sheet).matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\br="([A-Z]+)(\d+)"/.exec(cm[1]!);
    if (!ref || !cm[2]) continue;
    const t = /\bt="([^"]+)"/.exec(cm[1]!)?.[1] ?? "n";
    const v = /<v>([\s\S]*?)<\/v>/.exec(cm[2])?.[1];
    let val = "";
    if (t === "s") val = shared[Number(v)] ?? "";
    else if (t === "inlineStr") val = tValue(cm[2]);
    else if (v !== undefined) val = decode(v);
    val = val.trim();
    if (!val) continue;
    const r = Number(ref[2]);
    if (r > 20000) { if (opts.strictRows) throw new ImportError("xlsx_too_large"); continue; } // strict: never drop rows silently
    const row = grid.get(r) ?? new Map<number, string>();
    row.set(colIndex(ref[1]!), val);
    grid.set(r, row);
  }
  return grid;
}

const NO = new Set(["0", "non", "no", "n", "false", "faux", "-"]);
const isNumberLike = (s: string) => /^\d[\d.\-]*$/.test(s);
/** "100 – Cuisine", "100 - Cuisine", "100 Cuisine" or just "Cuisine". */
export function splitCentre(h: string): { code: string; name: string } {
  const m = /^(.+?)\s*[–—]\s*(.+)$/.exec(h) ?? /^(.+?)\s+-\s+(.+)$/.exec(h) ?? /^(\S+)\s+(.+)$/.exec(h);
  return m ? { code: m[1]!.trim().slice(0, 40), name: m[2]!.trim().slice(0, 200) } : { code: h.slice(0, 40), name: h.slice(0, 200) };
}

export function parseChart(data: Uint8Array, headerRow = 5): ParsedChart {
  const grid = readFirstSheet(data);
  const warnings: string[] = [];
  const head = grid.get(headerRow);
  if (!head || !head.size) throw new ImportError("header_row_empty");
  let vendorCol = 0, noteCol = 0;
  const centreCols: { col: number; code: string; name: string }[] = [];
  for (const [col, h] of [...head.entries()].sort((a, b) => a[0] - b[0])) {
    const low = h.toLowerCase();
    if (low.includes("fournisseur")) { if (!vendorCol) vendorCol = col; continue; }
    if (low.includes("consigne") || low.includes("note")) { if (!noteCol) noteCol = col; continue; }
    if (col <= 2) continue; // A and B hold the accounts
    centreCols.push({ col, ...splitCentre(h) });
  }
  const centres: ParsedChart["centres"] = [];
  const byCode = new Map<string, number>(); // code -> index
  const colCode = new Map<number, string>();
  for (const c of centreCols) {
    if (byCode.has(c.code)) warnings.push(`Centre « ${c.code} » en double : colonnes fusionnées.`);
    else { byCode.set(c.code, centres.length); centres.push({ code: c.code, name: c.name }); }
    colCode.set(c.col, c.code);
  }
  if (!centres.length) throw new ImportError("no_centres");
  if (centres.length > MAX_CENTRES) throw new ImportError("too_many_centres");

  const accounts: ParsedChart["accounts"] = [];
  const accIdx = new Map<string, number>();
  const links = new Map<string, ParsedChart["links"][number]>();
  const rows = [...grid.keys()].filter((r) => r > headerRow).sort((a, b) => a - b);
  for (const r of rows) {
    const row = grid.get(r)!;
    const a = row.get(1) ?? "", b = row.get(2) ?? "";
    let number = "", description = "";
    if (a && isNumberLike(a) && b) { number = a; description = b; }
    else if (b) {
      const m = /^(\S*\d\S*)\s+(.+)$/.exec(b);
      if (m) { number = m[1]!; description = m[2]!; }
      else if (isNumberLike(b)) { number = b; description = b; warnings.push(`Ligne ${r} : compte « ${b} » sans description.`); }
    }
    if (!number) { if ([...row.keys()].some((c) => colCode.has(c))) warnings.push(`Ligne ${r} ignorée : compte non reconnu.`); continue; }
    number = number.slice(0, 40); description = description.slice(0, 300);
    let i = accIdx.get(number);
    if (i === undefined) {
      if (accounts.length >= MAX_ACCOUNTS) throw new ImportError("too_many_accounts");
      i = accounts.length; accIdx.set(number, i); accounts.push({ number, description, internalNote: null });
    } else warnings.push(`Compte « ${number} » en double (ligne ${r}) : lignes fusionnées.`);
    const note = noteCol ? row.get(noteCol) : undefined;
    if (note) accounts[i]!.internalNote = note.slice(0, 1000);
    const vendor = vendorCol ? row.get(vendorCol)?.slice(0, 200) ?? null : null;
    for (const [col, code] of colCode) {
      const v = row.get(col);
      if (v && !NO.has(v.toLowerCase())) links.set(`${code}\u0000${number}`, { centreCode: code, accountNumber: number, suggestedVendor: vendor });
    }
  }
  if (!accounts.length) throw new ImportError("no_accounts");
  return { centres, accounts, links: [...links.values()], warnings: warnings.slice(0, 100) };
}

/** What the preview shows. */
export function previewOf(p: ParsedChart) {
  const linked = new Set(p.links.map((l) => l.accountNumber));
  return { centres: p.centres, accounts: p.accounts, links: p.links.length, accountsWithoutCentre: p.accounts.filter((a) => !linked.has(a.number)).map((a) => a.number), warnings: p.warnings };
}

/** Upserts by code / number (ids kept, switched back on) and replaces the client's links. Run inside the caller's transaction. */
export async function applyChart(db: pg.PoolClient, clientId: string, p: ParsedChart): Promise<{ centres: number; accounts: number; links: number }> {
  const centreId = new Map<string, string>(), accountId = new Map<string, string>();
  for (const [i, c] of p.centres.entries()) {
    const r = await db.query(
      `insert into bill_centres (client_id, code, name, sort, active) values ($1,$2,$3,$4,true)
       on conflict (client_id, code) do update set name = excluded.name, sort = excluded.sort, active = true returning id`, [clientId, c.code, c.name, i]);
    centreId.set(c.code, r.rows[0].id);
  }
  for (const a of p.accounts) {
    const r = await db.query(
      `insert into bill_accounts (client_id, number, description, internal_note, active) values ($1,$2,$3,$4,true)
       on conflict (client_id, number) do update set description = excluded.description, internal_note = coalesce(excluded.internal_note, bill_accounts.internal_note), active = true returning id`,
      [clientId, a.number, a.description, a.internalNote]);
    accountId.set(a.number, r.rows[0].id);
  }
  await db.query("delete from bill_centre_accounts where centre_id in (select id from bill_centres where client_id = $1)", [clientId]);
  for (const l of p.links) {
    await db.query("insert into bill_centre_accounts (centre_id, account_id, suggested_vendor) values ($1,$2,$3) on conflict do nothing", [centreId.get(l.centreCode), accountId.get(l.accountNumber), l.suggestedVendor]);
  }
  return { centres: p.centres.length, accounts: p.accounts.length, links: p.links.length };
}
