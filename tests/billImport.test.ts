import { describe, expect, test } from "vitest";
import { strToU8, zipSync } from "fflate";
import { ImportError, looksLikeZip, parseChart, previewOf, splitCentre } from "../apps/instance/src/lib/billImport.ts";
import { backoffMinutes } from "../apps/instance/src/lib/billSharePoint.ts";
import { digestMail, returnedMail, submittedMail } from "../apps/instance/src/lib/billMail.ts";
import { quebecDateTime } from "../apps/instance/src/lib/billSheetPdf.ts";

type Cell = string | number;
/** A minimal .xlsx: rows of cells (null = empty), strings go through sharedStrings like Excel does. */
function xlsx(rows: (Cell | null)[][], opts: { inline?: boolean } = {}): Uint8Array {
  const shared: string[] = [];
  const col = (i: number) => String.fromCharCode(65 + i);
  const xmlRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === "") return "";
    const ref = `${col(ci)}${ri + 1}`;
    if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
    if (opts.inline) return `<c r="${ref}" t="inlineStr"><is><t>${v.replace(/&/g, "&amp;")}</t></is></c>`;
    shared.push(v);
    return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
  }).join("")}</row>`).join("");
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8('<workbook xmlns:r="x"><sheets><sheet name="Plan" sheetId="1" r:id="rId7"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId7" Type="worksheet" Target="worksheets/sheet3.xml"/></Relationships>'),
    "xl/sharedStrings.xml": strToU8(`<sst>${shared.map((s) => `<si><t xml:space="preserve">${s.replace(/&/g, "&amp;")}</t></si>`).join("")}</sst>`),
    "xl/worksheets/sheet3.xml": strToU8(`<worksheet><sheetData>${xmlRows}</sheetData></worksheet>`),
  });
}

const sample = (): (Cell | null)[][] => [
  ["Plan comptable"], [], [], [],
  ["", "Compte", "100 – Cuisine", "200 - Salle", "300 Bar", "Fournisseur suggéré", "Consigne interne"],
  ["", "5010 Achats nourriture", "X", "", "x", "Sysco", "Pas de TPS sur le lait"],
  [6100, "Loyer & charges", "", "1", "", "", ""],
  ["", "7000 Compte orphelin", "", "", "", "", ""],
  ["", "5010 Achats nourriture", "", "X", "", "", ""],
];

describe("xlsx import", () => {
  test("reads centres, accounts, links, vendor and note", () => {
    const p = parseChart(xlsx(sample()));
    expect(p.centres).toEqual([{ code: "100", name: "Cuisine" }, { code: "200", name: "Salle" }, { code: "300", name: "Bar" }]);
    expect(p.accounts.map((a) => [a.number, a.description])).toEqual([["5010", "Achats nourriture"], ["6100", "Loyer & charges"], ["7000", "Compte orphelin"]]);
    expect(p.accounts[0]!.internalNote).toBe("Pas de TPS sur le lait");
    const key = (l: (typeof p.links)[number]) => `${l.centreCode}:${l.accountNumber}`;
    expect(p.links.map(key).sort()).toEqual(["100:5010", "200:5010", "200:6100", "300:5010"]); // the duplicate account row merges its links
    expect(p.links.find((l) => key(l) === "100:5010")!.suggestedVendor).toBe("Sysco");
    expect(p.warnings.some((w) => w.includes("5010"))).toBe(true);
  });
  test("preview lists accounts without a centre", () => {
    const v = previewOf(parseChart(xlsx(sample())));
    expect(v.links).toBe(4);
    expect(v.accountsWithoutCentre).toEqual(["7000"]);
  });
  test("custom header row and inline strings", () => {
    const rows: (Cell | null)[][] = [["", "Compte", "1 – A"], ["", "10 Test", "X"]];
    const p = parseChart(xlsx(rows, { inline: true }), 1);
    expect(p.centres).toEqual([{ code: "1", name: "A" }]);
    expect(p.links).toHaveLength(1);
  });
  test("refuses what is not a workbook", () => {
    expect(looksLikeZip(strToU8("hello world"))).toBe(false);
    expect(() => parseChart(strToU8("hello world"))).toThrow(ImportError);
    expect(() => parseChart(zipSync({ "a.txt": strToU8("x") }))).toThrow(ImportError);
    expect(() => parseChart(xlsx(sample()), 2)).toThrow(/header_row_empty/);
  });
  test("centre header forms", () => {
    expect(splitCentre("100 – Cuisine")).toEqual({ code: "100", name: "Cuisine" });
    expect(splitCentre("A-1 Cuisine")).toEqual({ code: "A-1", name: "Cuisine" });
    expect(splitCentre("Cuisine")).toEqual({ code: "Cuisine", name: "Cuisine" });
  });
});

describe("bill sharepoint and mail helpers", () => {
  test("backoff doubles and is capped", () => {
    expect([1, 2, 3, 4].map(backoffMinutes)).toEqual([15, 30, 60, 120]);
    expect(backoffMinutes(20)).toBe(720);
  });
  test("Quebec date-time to the second", () => {
    expect(quebecDateTime("2026-12-08T19:03:22.000Z")).toBe("2026-12-08 14:03:22");
    expect(quebecDateTime("2026-07-08T04:00:00.000Z")).toBe("2026-07-08 00:00:00");
  });
  test("mails are French, escaped and carry the link", () => {
    const b = { id: "i", title: "T", vendor: "Telus <b>", number: "F1", totalCents: 123456, clientName: "La Marée", link: "https://x/bills/i" };
    const m = submittedMail("Cabinet", b);
    expect(m.subject).toBe("Facture à approuver : Telus <b> · nº F1 · 1 234,56 $");
    expect(m.html).toContain("Telus &lt;b&gt;");
    expect(m.html).toContain("https://x/bills/i");
    expect(returnedMail("C", b, "refuse", "Doublon").subject.startsWith("Facture refusée")).toBe(true);
    expect(digestMail("C", "Factures en attente", [b, b], "Ouvrir").subject).toBe("Factures en attente (2)");
  });
});
