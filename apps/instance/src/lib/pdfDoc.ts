import PDFDocument from "pdfkit";

// Invoice and credit note PDFs, drawn server side with pdfkit (MIT; pure JS, no browser engine). The standard Helvetica font
// is used, so every text goes through `clean` first: only characters that font can show (Latin-1 and a few typographic ones)
// are kept, control characters are dropped and long texts are cut. Nothing from the data is ever interpreted as markup.
export interface PdfFirm { name: string; color: string; address: string; gstNumber: string; qstNumber: string; footer: string; phone: string; email: string; website: string; paymentInstructions: string; logo: { type: string; data: Buffer } | null }
export interface PdfLine { description: string; quantity: number; unitPrice: number; amount: number }
export interface PdfDoc {
  kind: "invoice" | "credit";
  number: string;
  status: string; // draft | sent | paid | void | issued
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
  fr: { invoice: "FACTURE", credit: "NOTE DE CRÉDIT", titleInvoice: "Facture", titleCredit: "Note de crédit", date: "Date", draft: "BROUILLON", void: "ANNULÉE", billTo: "Facturer à", creditTo: "Créditer à", numInvoice: "# facture", numCredit: "# note de crédit", due: "Paiement dû", po: "PO", related: "Facture visée", reason: "Motif : ", desc: "Description", qty: "Quantité", rate: "Taux", amount: "Montant", notes: "Notes", subtotal: "Montant avant taxes", taxes: "Total Taxes", noTax: "Sans taxes", gst: "TPS", qst: "TVQ", total: "Grand Total", creditTotal: "Total du crédit", paid: "Payé / crédits appliqués", balance: "Solde à payer" },
  en: { invoice: "INVOICE", credit: "CREDIT NOTE", titleInvoice: "Invoice", titleCredit: "Credit note", date: "Date", draft: "DRAFT", void: "VOID", billTo: "Bill to", creditTo: "Credit to", numInvoice: "Invoice #", numCredit: "Credit note #", due: "Payment due", po: "PO", related: "Related invoice", reason: "Reason: ", desc: "Description", qty: "Quantity", rate: "Rate", amount: "Amount", notes: "Notes", subtotal: "Amount before taxes", taxes: "Total taxes", noTax: "No taxes", gst: "GST", qst: "QST", total: "Grand total", creditTotal: "Credit total", paid: "Paid / credits applied", balance: "Balance due" },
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

export function renderPdf(d: PdfDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 48, bufferPages: true, info: { Title: clean(`${d.kind === "credit" ? T[d.lang === "en" ? "en" : "fr"].titleCredit : T[d.lang === "en" ? "en" : "fr"].titleInvoice} ${d.number}`, 100), Producer: "Hexa", Creator: "Hexa" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try { draw(doc, d); pageNumbers(doc); doc.end(); } catch (e) { reject(e); }
  });
}

function draw(doc: PDFKit.PDFDocument, d: PdfDoc) {
  // Layout of the Akab client portal invoice (boxed date, bill-to box, ruled table, totals, conditions at the foot, page numbers),
  // in the firm's own name, logo and color.
  const color = hex(d.firm.color), L = 48, R = 612 - 48, BOTTOM = 742;
  const credit = d.kind === "credit";
  const lang: Lang = d.lang === "en" ? "en" : "fr";
  const t = T[lang];
  const fmt = lang === "en" ? fmtEn : fmtFr;
  const fdate = (s: string | undefined) => fdateL(s, lang);
  const qty = (n: number) => qtyL(n, lang);
  const rate = (n: number) => rateL(n, lang);
  const ink = () => doc.fillColor("#000").strokeColor("#000").lineWidth(0.7);
  const f = (bold = false, size = 8) => ink().font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size);

  // ---- Header: logo (or firm name) and firm block on the left, boxed date on the right
  let y = 40;
  if (d.firm.logo && /^image\/(png|jpeg)$/.test(d.firm.logo.type)) {
    try { doc.image(d.firm.logo.data, L, y, { fit: [200, 52] }); y += 60; } catch { /* a logo the library cannot read is skipped */ }
  }
  doc.fillColor(color).font("Helvetica-Bold").fontSize(14).text(clean(d.firm.name, 80), L, y, { width: 280 });
  y = doc.y + 3;
  f();
  const firmLines = [...clean(d.firm.address, 300).split("\n"), d.firm.gstNumber ? `${t.gst} : ${clean(d.firm.gstNumber, 40)}` : "", d.firm.qstNumber ? `${t.qst} : ${clean(d.firm.qstNumber, 40)}` : ""].filter((x) => x.trim());
  for (const t of firmLines) { doc.text(t, L, y, { width: 280 }); y += 10.5; }
  const top = 40;
  doc.fillColor(color).font("Helvetica-Bold").fontSize(16).text(credit ? t.credit : t.invoice, R - 220, top, { width: 220, align: "right" });
  doc.rect(R - 96, top + 26, 96, 40).stroke();
  f(true).text(t.date, R - 96, top + 32, { width: 96, align: "center" });
  f().text(fdate(d.issueDate), R - 96, top + 50, { width: 96, align: "center" });
  const st = d.status === "draft" ? t.draft : d.status === "void" ? t.void : undefined;
  if (st) { doc.fillColor("#b91c1c").font("Helvetica-Bold").fontSize(12).text(st, R - 220, top + 72, { width: 220, align: "right" }); }

  // ---- Bill-to box on the left, document figures on the right
  const boxY = Math.max(y, top + 96) + 12;
  doc.rect(L, boxY, 220, 62).stroke();
  doc.moveTo(L, boxY + 15).lineTo(L + 220, boxY + 15).stroke();
  f(true).text(credit ? t.creditTo : t.billTo, L + 6, boxY + 4);
  f();
  const place = [d.client.city, d.client.province].map((x) => clean(x, 80)).filter(Boolean).join(", ");
  const billTo = [clean(d.client.name, 120), clean(d.client.address, 120), [place, clean(d.client.postalCode, 20)].filter(Boolean).join(" ")].filter(Boolean);
  let by = boxY + 21;
  for (const t of billTo.slice(0, 4)) { doc.text(t, L + 6, by, { width: 208, height: 10, ellipsis: true }); by += 10; }
  const info: [string, string][] = [[credit ? t.numCredit : t.numInvoice, clean(d.number, 40)]];
  if (!credit && d.dueDate) info.push([t.due, fdate(d.dueDate)]);
  if (d.poNumber) info.push([t.po, clean(d.poNumber, 60)]);
  if (d.relatedNumber) info.push([t.related, clean(d.relatedNumber, 40)]);
  let iy = boxY + 18;
  for (const [k, v] of info) {
    const label = `${k} : `;
    f(true); const lw = doc.widthOfString(label);
    f(); const vw = doc.widthOfString(v);
    const x = R - lw - vw;
    f(true).text(label, x, iy, { lineBreak: false });
    f().text(v, x + lw, iy, { lineBreak: false });
    iy += 13;
  }
  y = Math.max(boxY + 62, iy) + 12;
  if (d.reason) {
    f(true).text(t.reason, L, y, { continued: true }); f().text(clean(d.reason, 500), { width: R - L });
    y = doc.y + 10;
  }

  // ---- Ruled table
  const cols = [{ w: 296, a: "left" as const, h: t.desc }, { w: 60, a: "right" as const, h: t.qty }, { w: 76, a: "right" as const, h: t.rate }, { w: 84, a: "right" as const, h: t.amount }];
  const header = () => {
    let x = L; f(true);
    for (const c of cols) { doc.rect(x, y, c.w, 20).stroke(); doc.text(c.h, x + 3, y + 6, { width: c.w - 6, align: c.a }); x += c.w; }
    y += 20; f();
  };
  header();
  for (const l of d.lines) {
    const desc = clean(l.description, 500);
    f();
    const h = Math.max(16, doc.heightOfString(desc, { width: cols[0]!.w - 6 }) + 8);
    if (y + h > BOTTOM - 20) { doc.addPage(); y = 40; header(); }
    const cells = [desc, qty(l.quantity), fmt(l.unitPrice), fmt(l.amount)];
    let x = L;
    cols.forEach((c, i) => { doc.rect(x, y, c.w, h).stroke(); doc.text(cells[i]!, x + 3, y + 4, { width: c.w - 6, align: c.a }); x += c.w; });
    y += h;
  }

  // ---- Conditions on the left, totals on the right
  y += 12;
  if (y + 150 > BOTTOM) { doc.addPage(); y = 40; }
  const tTop = y;
  let ly = y;
  const pay = clean(d.firm.paymentInstructions, 1500).trim();
  if (pay && !credit) { f().text(pay, L, ly, { width: 270, lineGap: 1 }); ly = doc.y + 8; }
  if (d.notes) { f(true).text(t.notes, L, ly); f().text(clean(d.notes, 2000), L, doc.y + 2, { width: 270, lineGap: 1 }); ly = doc.y + 8; }
  const tx = 330, tw = R - tx;
  let ty = tTop;
  const pair = (label: string, value: string, bold = true, indent = 0, size = 8) => {
    f(bold, size).text(label, tx + indent, ty, { width: tw - indent - 80, lineBreak: false });
    f(false, size).text(value, tx, ty, { width: tw, align: "right", lineBreak: false });
    ty += size + 6;
  };
  pair(t.subtotal, fmt(d.subtotal));
  ty += 4;
  f(true).text(t.taxes, tx, ty); ty += 14;
  if (d.gst === 0 && d.qst === 0) { f().text(t.noTax, tx, ty); ty += 12; }
  else { pair(`${t.gst} (${rate(d.rates.gst)} %)`, fmt(d.gst), false, 12); pair(`${t.qst} (${rate(d.rates.qst)} %)`, fmt(d.qst), false, 12); }
  ty += 6;
  doc.fillColor(color).font("Helvetica-Bold").fontSize(12).text(credit ? t.creditTotal : t.total, tx, ty, { width: 140, lineBreak: false });
  doc.text(fmt(d.total), tx, ty, { width: tw, align: "right", lineBreak: false });
  ty += 22;
  if (!credit && d.paid) { ty -= 6; pair(t.paid, `-${fmt(d.paid)}`, false, 0, 9); }
  if (!credit && d.balance !== undefined && d.status !== "draft" && d.status !== "void") {
    f(true, 12).text(t.balance, tx, ty, { width: 140, lineBreak: false });
    doc.text(fmt(d.balance), tx, ty, { width: tw, align: "right", lineBreak: false });
    ty += 22;
  }

  // ---- Firm conditions at the foot
  y = Math.max(ly, ty) + 10;
  const foot = clean(d.firm.footer, 600).trim();
  if (foot) {
    f(false, 7.5);
    const h = doc.heightOfString(foot, { width: R - L, lineGap: 1 });
    if (y + h + 10 > BOTTOM) { doc.addPage(); y = 40; }
    doc.lineWidth(0.5).strokeColor("#999").moveTo(L, y).lineTo(R, y).stroke();
    doc.fillColor("#222").text(foot, L, y + 6, { width: R - L, lineGap: 1 });
  }
}

/** Page numbers at the foot of every page (the bottom margin is dropped first: writing under it would add a blank page). */
function pageNumbers(doc: PDFKit.PDFDocument) {
  const r = doc.bufferedPageRange();
  for (let i = 0; i < r.count; i++) {
    doc.switchToPage(r.start + i);
    doc.page.margins.bottom = 0;
    doc.fillColor("#000").font("Helvetica").fontSize(9).text(String(i + 1), 48, 758, { width: 516, align: "center", lineBreak: false });
  }
}
