import PDFDocument from "pdfkit";

// Invoice and credit note PDFs (layout: the firm's QuickBooks invoice structure, restyled), drawn server side with pdfkit (MIT; pure JS, no browser engine). The standard Helvetica font
// is used, so every text goes through `clean` first: only characters that font can show (Latin-1 and a few typographic ones)
// are kept, control characters are dropped and long texts are cut. Nothing from the data is ever interpreted as markup.
export interface PdfFirm { name: string; color: string; address: string; gstNumber: string; qstNumber: string; footer: string; phone: string; email: string; website: string; paymentInstructions: string; logo: { type: string; data: Buffer } | null }
export interface PdfLine { description: string; note?: string; unit?: string; quantity: number; unitPrice: number; amount: number }
export interface PdfDoc {
  kind: "invoice" | "credit";
  number: string;
  status: string; // draft | sent | paid | void | issued | preview (not an invoice yet: watermarked)
  issueDate: string;
  dueDate?: string;
  poNumber?: string;
  relatedNumber?: string | null; // credit note: the invoice it relates to
  reason?: string;
  client: { name: string; address: string; city: string; province: string; postalCode: string };
  lines: PdfLine[];
  subtotal: number; gst: number; qst: number; total: number;
  rates: { gst: number; qst: number };
  paid?: number; balance?: number;
  notes: string;
  firm: PdfFirm;
  lang?: "fr" | "en";
  termsDays?: number; // invoice: days between issue and due date (0 = due on receipt), shown as the payment terms
}

const CP1252_EXTRA = new Map<string, string>([["’", "'"], ["‘", "'"], ["“", '"'], ["”", '"'], ["–", "-"], ["—", "-"], ["…", "..."], ["•", "-"], [" ", " "], [" ", " "], ["−", "-"], ["→", "->"]]);
/** Text the Helvetica font can draw: no control characters, Latin-1 only, cut at `max`. */
export function clean(s: unknown, max = 600): string {
  const t = String(s ?? "").normalize("NFC").slice(0, max * 2);
  let out = "";
  for (const ch of t) {
    const x = CP1252_EXTRA.get(ch);
    if (x !== undefined) out += x;
    else if (ch === "\n") out += ch;
    else if (ch === "\t") out += " ";
    else {
      const c = ch.codePointAt(0)!;
      if (c < 32 || c === 127 || (c >= 128 && c < 160)) continue;
      out += c <= 255 ? ch : "?";
    }
  }
  return out.slice(0, max);
}
type Lang = "fr" | "en";
const T = {
  fr: {
    invoice: "FACTURE", credit: "NOTE DE CRÉDIT", titleInvoice: "Facture", titleCredit: "Note de crédit", draft: "BROUILLON", void: "ANNULÉE", preview: "APERÇU",
    billTo: "FACTURÉ À", creditTo: "CRÉDITÉ À", numInvoice: "Nº DE FACTURE", numCredit: "Nº DE NOTE", date: "DATE", due: "ÉCHÉANCE", terms: "MODALITÉS", po: "Nº DE BON DE COMMANDE", related: "FACTURE VISÉE", reason: "Motif : ",
    onReceipt: "Payable sur réception", net: "Net", days: "jours", qty: "QTÉ", rate: "TAUX", amount: "MONTANT", notes: "NOTES",
    subtotal: "TOTAL PARTIEL", total: "TOTAL", creditTotal: "TOTAL DU CRÉDIT", paid: "Payé / crédits appliqués", balance: "SOLDE À PAYER", noTax: "Sans taxes",
    gst: "TPS", qst: "TVQ", gstNo: "Nº d'inscription à la TPS/TVH : ", qstNo: "Nº d'enregistrement de la TVQ : ", taxSummary: "SOMMAIRE DE LA TAXE DE VENTE", taxRate: "TAUX", taxTax: "TAXE", taxNet: "NET", page: "Page",
  },
  en: {
    invoice: "INVOICE", credit: "CREDIT NOTE", titleInvoice: "Invoice", titleCredit: "Credit note", draft: "DRAFT", void: "VOID", preview: "PREVIEW",
    billTo: "BILL TO", creditTo: "CREDIT TO", numInvoice: "INVOICE NO.", numCredit: "CREDIT NOTE NO.", date: "DATE", due: "DUE DATE", terms: "TERMS", po: "PO NUMBER", related: "RELATED INVOICE", reason: "Reason: ",
    onReceipt: "Due on receipt", net: "Net", days: "days", qty: "QTY", rate: "RATE", amount: "AMOUNT", notes: "NOTES",
    subtotal: "SUBTOTAL", total: "TOTAL", creditTotal: "CREDIT TOTAL", paid: "Paid / credits applied", balance: "BALANCE DUE", noTax: "No taxes",
    gst: "GST", qst: "QST", gstNo: "GST/HST registration no.: ", qstNo: "QST registration no.: ", taxSummary: "SALES TAX SUMMARY", taxRate: "RATE", taxTax: "TAX", taxNet: "NET", page: "Page",
  },
} as const;
const fmtEn = (n: number) => { const [i, d] = Math.abs(n).toFixed(2).split("."); return `${n < 0 ? "-" : ""}$${i!.replace(/([0-9])(?=([0-9]{3})+$)/g, "$1,")}.${d}`; };
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtFr = (n: number) => { const [i, d] = Math.abs(n).toFixed(2).split("."); return `${n < 0 ? "-" : ""}${i!.replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${d} $`; };
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
/** "1 déc. 2026", like the rest of the app. */
const fdateL = (s: string | undefined, lang: Lang) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s ?? "")); return m ? (lang === "en" ? `${MONTHS_EN[Number(m[2]) - 1] ?? ""} ${Number(m[3])}, ${m[1]}` : `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ""} ${m[1]}`) : ""; };
const qtyL = (n: number, lang: Lang) => { const t = String(Math.round(n * 1000) / 1000); return lang === "en" ? t : t.replace(".", ","); };
const rateL = (n: number, lang: Lang) => (lang === "en" ? String(n) : String(n).replace(".", ","));
const hex = (c: string) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#6d4aff");
/** The color mixed with white: `a` is the share of color kept (0.1 = a very light tint). */
const tint = (c: string, a: number) => "#" + [1, 3, 5].map((i) => Math.round(255 - (255 - parseInt(c.slice(i, i + 2), 16)) * a).toString(16).padStart(2, "0")).join("");

export function renderPdf(d: PdfDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const lang: Lang = d.lang === "en" ? "en" : "fr";
    const doc = new PDFDocument({ size: "LETTER", margin: 54, bufferPages: true, info: { Title: clean(`${d.kind === "credit" ? T[lang].titleCredit : T[lang].titleInvoice} ${d.number}`, 100), Producer: "Hexa", Creator: "Hexa" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try { draw(doc, d); footers(doc, d, lang); if (d.status === "preview") watermark(doc, T[lang].preview); doc.end(); } catch (e) { reject(e); }
  });
}

const INK = "#1f2328", MUTED = "#6b7280", HAIR = "#e3e5e8", ZEBRA = "#f8f8f9", ALERT = "#b91c1c";
const L = 54, R = 558, W = R - L, TOP = 54, BOTTOM = 730;

function draw(doc: PDFKit.PDFDocument, d: PdfDoc) {
  // The structure of the firm's QuickBooks invoice (firm block + logo, title, bill-to and figures, lines, payment instructions and
  // totals, sales tax summary), on a 504 pt wide grid, in the firm's own logo and color used sparingly.
  const color = hex(d.firm.color), band = tint(color, 0.1), rule = tint(color, 0.35);
  const credit = d.kind === "credit";
  const lang: Lang = d.lang === "en" ? "en" : "fr";
  const t = T[lang];
  const fmt = lang === "en" ? fmtEn : fmtFr;
  const fdate = (s: string | undefined) => fdateL(s, lang);
  const f = (bold = false, size = 9, c = INK) => doc.fillColor(c).strokeColor(HAIR).lineWidth(0.5).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);
  const label = (txt: string, x: number, y: number, o: { width?: number; align?: "left" | "right" | "center"; c?: string } = {}) => f(true, 7, o.c ?? MUTED).text(txt, x, y, { characterSpacing: 0.7, lineBreak: false, ...o });
  const hline = (y: number, c = HAIR, w = 0.5) => doc.save().lineWidth(w).strokeColor(c).moveTo(L, y).lineTo(R, y).stroke().restore();

  // ---- Header: firm block on the left, logo on the right
  let y = TOP;
  const logoOk = !!d.firm.logo && /^image\/(png|jpeg)$/.test(d.firm.logo.type);
  let ly = y;
  f(true, 11).text(clean(d.firm.name, 80), L, ly, { width: 270 });
  ly = doc.y + 3;
  const place = clean(d.firm.address, 300).split("\n");
  const firmLines = [...place, clean(d.firm.phone, 40), clean(d.firm.email, 80), clean(d.firm.website, 80)].filter((x) => x.trim());
  f(false, 8.5, MUTED);
  for (const x of firmLines) { doc.text(x, L, ly, { width: 270, lineBreak: false }); ly += 12; }
  ly += 2;
  if (d.firm.gstNumber) { f(false, 7.5, MUTED).text(`${t.gstNo}${clean(d.firm.gstNumber, 40)}`, L, ly, { width: 300, lineBreak: false }); ly += 11; }
  if (d.firm.qstNumber) { f(false, 7.5, MUTED).text(`${t.qstNo}${clean(d.firm.qstNumber, 40)}`, L, ly, { width: 300, lineBreak: false }); ly += 11; }
  let logoBottom = y;
  if (logoOk) {
    try { const img = (doc as any).openImage(d.firm.logo!.data); const sc = Math.min(190 / img.width, 74 / img.height); doc.image(img, R - img.width * sc, y, { width: img.width * sc, height: img.height * sc }); logoBottom = y + img.height * sc; } catch { /* a logo the library cannot read is skipped */ }
  }
  y = Math.max(ly, logoBottom) + 22;

  // ---- Title (and the DRAFT / VOID mark next to it)
  doc.save().font("Helvetica-Bold").fontSize(26).fillColor(color).text(credit ? t.credit : t.invoice, L, y, { characterSpacing: 1.2, lineBreak: false }).restore();
  const st = d.status === "draft" || d.status === "preview" ? t.draft : d.status === "void" ? t.void : undefined;
  if (st) {
    f(true, 10, ALERT); const w = doc.widthOfString(st) + 20;
    doc.save().lineWidth(1).strokeColor(ALERT).roundedRect(R - w, y + 6, w, 22, 3).stroke().restore();
    f(true, 10, ALERT).text(st, R - w, y + 12, { width: w, align: "center", lineBreak: false });
  }
  y += 44;

  // ---- Bill-to on the left, figures on the right
  const top = y;
  label(credit ? t.creditTo : t.billTo, L, y);
  let by = y + 14;
  const cityLine = [clean(d.client.city, 80), clean(d.client.province, 80)].filter(Boolean).join(", ");
  const billTo = [clean(d.client.name, 120), ...clean(d.client.address, 200).split("\n"), [cityLine, clean(d.client.postalCode, 20)].filter(Boolean).join(" ")].filter((x) => x.trim());
  billTo.slice(0, 6).forEach((x, i) => { f(i === 0, i === 0 ? 10.5 : 9, i === 0 ? INK : "#3b4048").text(x, L, by, { width: 250, height: 13, ellipsis: true, lineBreak: false }); by += i === 0 ? 15 : 12.5; });
  const termsTxt = d.termsDays === undefined ? "" : d.termsDays <= 0 ? t.onReceipt : `${t.net} ${d.termsDays}`;
  const info: [string, string][] = [[credit ? t.numCredit : t.numInvoice, clean(d.number, 40)], [t.date, fdate(d.issueDate)]];
  if (!credit && d.dueDate) info.push([t.due, fdate(d.dueDate)]);
  if (!credit && termsTxt) info.push([t.terms, termsTxt]);
  if (d.poNumber) info.push([t.po, clean(d.poNumber, 60)]);
  if (d.relatedNumber) info.push([t.related, clean(d.relatedNumber, 40)]);
  let iy = y;
  for (const [k, v] of info) {
    label(k, 330, iy + 1.5, { width: 112 });
    f(false, 9.5).text(v, 448, iy, { width: R - 448, align: "right", lineBreak: false });
    iy += 16;
  }
  y = Math.max(by, iy, top + 40) + 14;
  if (d.reason) {
    f(true, 9).text(t.reason, L, y, { continued: true }); f(false, 9).text(clean(d.reason, 500), { width: W });
    y = doc.y + 10;
  }
  hline(y, rule, 0.8);
  y += 22;

  // ---- Lines table: description | qty | rate | amount
  const cw = { desc: 286, qty: 62, rate: 72, amt: 84 };
  const xq = L + cw.desc, xr = xq + cw.qty, xa = xr + cw.rate;
  const header = () => {
    doc.save().rect(L, y, W, 22).fill(band).restore();
    label("DESCRIPTION", L + 12, y + 7.5, { c: color });
    label(t.qty, xq, y + 7.5, { width: cw.qty, align: "right", c: color }); label(t.rate, xr, y + 7.5, { width: cw.rate, align: "right", c: color }); label(t.amount, xa, y + 7.5, { width: cw.amt - 12, align: "right", c: color });
    y += 22;
  };
  header();
  let n = 0;
  for (const l of d.lines) {
    const parts = clean(l.description, 1500).split("\n").map((x) => x.trim()).filter(Boolean);
    const title = parts[0] ?? "", rest = [...parts.slice(1), ...clean(l.note ?? "", 1000).split("\n").map((x) => x.trim()).filter(Boolean)].join("\n"); // the free note sits under the line
    const dw = cw.desc - 12 - 12;
    f(true, 9.5); const th = doc.heightOfString(title, { width: dw });
    let rh = 0;
    if (rest) { f(false, 8.5); rh = doc.heightOfString(rest, { width: dw, lineGap: 2.5 }) + 3; }
    const h = Math.max(30, th + rh + 18);
    if (y + h > BOTTOM) { doc.addPage(); y = TOP; header(); }
    if (n % 2 === 1) doc.save().rect(L, y, W, h).fill(ZEBRA).restore();
    f(true, 9.5).text(title, L + 12, y + 9, { width: dw });
    if (rest) f(false, 8.5, MUTED).text(rest, L + 12, y + 9 + th + 3, { width: dw, lineGap: 2.5 });
    f(false, 9.5).text(qtyL(l.quantity, lang) + (l.unit === "h" ? " h" : ""), xq, y + 9, { width: cw.qty, align: "right", lineBreak: false });
    f(false, 9.5).text(fmt(l.unitPrice), xr, y + 9, { width: cw.rate, align: "right", lineBreak: false });
    f(true, 9.5).text(fmt(l.amount), xa, y + 9, { width: cw.amt - 12, align: "right", lineBreak: false });
    y += h; hline(y);
    n++;
  }
  y += 24;

  // ---- Payment instructions / notes on the left, totals on the right
  const showBalance = !credit && d.balance !== undefined && d.status !== "draft" && d.status !== "void" && d.status !== "preview";
  const tx = 330, tw = R - tx;
  const totalsH = 18 + (d.gst === 0 && d.qst === 0 ? 18 : 36) + 34 + (showBalance ? 46 : 0) + (!credit && d.paid ? 18 : 0);
  if (y + totalsH > BOTTOM) { doc.addPage(); y = TOP; }
  const tTop = y;
  let lyy = y;
  const pay = clean(d.firm.paymentInstructions, 1500).trim();
  if (pay && !credit) { f(false, 9.5).text(pay, L, lyy, { width: 240, lineGap: 2 }); lyy = doc.y + 12; }
  if (d.notes) { label(t.notes, L, lyy); f(false, 8.5, MUTED).text(clean(d.notes, 2000), L, lyy + 12, { width: 240, lineGap: 2 }); lyy = doc.y + 10; }
  let ty = tTop;
  const row = (k: string, v: string, o: { bold?: boolean; size?: number; c?: string } = {}) => {
    f(false, o.size ?? 9.5, o.c ?? MUTED).text(k, tx, ty, { width: 130, lineBreak: false });
    f(o.bold ?? false, o.size ?? 9.5, o.c ?? INK).text(v, tx, ty, { width: tw, align: "right", lineBreak: false });
    ty += 18;
  };
  row(t.subtotal, fmt(d.subtotal));
  if (d.gst === 0 && d.qst === 0) row(t.noTax, fmt(0));
  else { row(`${t.gst} @ ${rateL(d.rates.gst, lang)} %`, fmt(d.gst)); row(`${t.qst} @ ${rateL(d.rates.qst, lang)} %`, fmt(d.qst)); }
  doc.save().lineWidth(0.5).strokeColor(HAIR).moveTo(tx, ty + 2).lineTo(R, ty + 2).stroke().restore();
  ty += 10;
  const big = !showBalance;
  row(credit ? t.creditTotal : t.total, fmt(d.total), { bold: true, c: INK, size: big ? 12 : 9.5 });
  if (big) ty += 4;
  if (!credit && d.paid) row(t.paid, `-${fmt(d.paid)}`);
  if (showBalance) {
    ty += 4;
    doc.save().rect(tx - 12, ty, tw + 12, 36).fill(band).restore();
    doc.save().rect(tx - 12, ty, 3, 36).fill(color).restore();
    f(true, 8, color).text(t.balance, tx, ty + 14, { width: 120, characterSpacing: 0.6, lineBreak: false });
    f(true, 16, color).text(fmt(d.balance!), tx, ty + 10, { width: tw - 12, align: "right", lineBreak: false });
    ty += 36;
  }
  y = Math.max(lyy, ty) + 22;

  // ---- Sales tax summary
  if (d.gst !== 0 || d.qst !== 0) {
    const sumH = 22 + 2 * 22 + 30;
    if (y + sumH > BOTTOM) { doc.addPage(); y = TOP; }
    f(true, 8, INK).text(t.taxSummary, L, y, { characterSpacing: 0.7, lineBreak: false });
    y += 16;
    doc.save().rect(L, y, W, 22).fill(band).restore();
    f(true, 7, color).text(t.taxRate, L + 12, y + 7.5, { characterSpacing: 0.7, lineBreak: false });
    f(true, 7, color).text(t.taxTax, 330, y + 7.5, { width: 100, align: "right", characterSpacing: 0.7, lineBreak: false });
    f(true, 7, color).text(t.taxNet, 440, y + 7.5, { width: R - 440 - 12, align: "right", characterSpacing: 0.7, lineBreak: false });
    y += 22;
    const net = (tax: number, rt: number) => (rt > 0 && Math.abs(tax - d.subtotal * rt / 100) > 0.02 ? Math.round((tax / (rt / 100)) * 100) / 100 : d.subtotal);
    for (const [k, tax, rt] of [[t.gst, d.gst, d.rates.gst], [t.qst, d.qst, d.rates.qst]] as [string, number, number][]) {
      f(false, 9, INK).text(`${k} @ ${rateL(rt, lang)} %`, L + 12, y + 7, { lineBreak: false });
      f(false, 9, INK).text(fmt(tax), 330, y + 7, { width: 100, align: "right", lineBreak: false });
      f(false, 9, INK).text(fmt(net(tax, rt)), 440, y + 7, { width: R - 440 - 12, align: "right", lineBreak: false });
      y += 22; hline(y);
    }
    y += 16;
  }

  // ---- The firm's own conditions
  const foot = clean(d.firm.footer, 600).trim();
  if (foot) {
    f(false, 7.5, MUTED);
    const h = doc.heightOfString(foot, { width: W, lineGap: 1.5 });
    if (y + h + 12 > BOTTOM) { doc.addPage(); y = TOP; }
    f(false, 7.5, MUTED).text(foot, L, y, { width: W, lineGap: 1.5 });
  }
}

/** Page X / Y and the document name at the foot of every page (the bottom margin is dropped first: writing under it would add a blank page). */
function footers(doc: PDFKit.PDFDocument, d: PdfDoc, lang: Lang) {
  const r = doc.bufferedPageRange();
  const name = `${d.kind === "credit" ? T[lang].titleCredit : T[lang].titleInvoice} ${clean(d.number, 40)}`;
  for (let i = 0; i < r.count; i++) {
    doc.switchToPage(r.start + i);
    doc.page.margins.bottom = 0;
    doc.save().lineWidth(0.5).strokeColor(HAIR).moveTo(L, 742).lineTo(R, 742).stroke().restore();
    doc.fillColor(MUTED).font("Helvetica").fontSize(7.5);
    doc.text(`${clean(d.firm.name, 80)}  ·  ${name}`, L, 752, { width: 360, lineBreak: false });
    doc.text(`${T[lang].page} ${i + 1} / ${r.count}`, R - 120, 752, { width: 120, align: "right", lineBreak: false });
  }
}

/** A big pale diagonal mark on every page: the document is a preview, not an invoice. */
function watermark(doc: PDFKit.PDFDocument, text: string) {
  const r = doc.bufferedPageRange();
  for (let i = 0; i < r.count; i++) {
    doc.switchToPage(r.start + i);
    doc.save();
    doc.rotate(-35, { origin: [306, 396] });
    doc.fillColor("#b91c1c").fillOpacity(0.13).font("Helvetica-Bold").fontSize(110);
    doc.text(text, 0, 396 - 55, { width: 612, align: "center", lineBreak: false });
    doc.restore();
  }
}
