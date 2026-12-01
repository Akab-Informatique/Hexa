import PDFDocument from "pdfkit";

// Invoice and credit note PDFs, drawn server side with pdfkit (MIT; pure JS, no browser engine). The standard Helvetica font
// is used, so every text goes through `clean` first: only characters that font can show (Latin-1 and a few typographic ones)
// are kept, control characters are dropped and long texts are cut. Nothing from the data is ever interpreted as markup.
export interface PdfFirm { name: string; color: string; address: string; gstNumber: string; qstNumber: string; footer: string; logo: { type: string; data: Buffer } | null }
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
const fmt = (n: number) => { const [i, d] = Math.abs(n).toFixed(2).split("."); return `${n < 0 ? "-" : ""}${i!.replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${d} $`; };
const fdate = (s: string | undefined) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s ?? "")); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
const hex = (c: string) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#6d4aff");

const STATUS: Record<string, string> = { draft: "BROUILLON", void: "ANNULEE" };

export function renderPdf(d: PdfDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 48, info: { Title: clean(`${d.kind === "credit" ? "Note de credit" : "Facture"} ${d.number}`, 100), Producer: "Hexa", Creator: "Hexa" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try { draw(doc, d); doc.end(); } catch (e) { reject(e); }
  });
}

function draw(doc: PDFKit.PDFDocument, d: PdfDoc) {
  const color = hex(d.firm.color), L = 48, R = 612 - 48, W = R - L;
  const title = d.kind === "credit" ? "NOTE DE CREDIT" : "FACTURE";
  // ---- Header: logo or firm name on the left, document box on the right
  let y = 48, leftY = y;
  if (d.firm.logo && /^image\/(png|jpeg)$/.test(d.firm.logo.type)) {
    try { doc.image(d.firm.logo.data, L, y, { fit: [150, 50] }); leftY = y + 56; } catch { /* a logo the library cannot read is skipped */ }
  }
  doc.fillColor(color).font("Helvetica-Bold").fontSize(18).text(clean(d.firm.name, 80), L, leftY, { width: 290 });
  leftY = doc.y;
  doc.fillColor("#444").font("Helvetica").fontSize(9);
  const firmLines = [clean(d.firm.address, 300), d.firm.gstNumber ? `TPS/GST : ${clean(d.firm.gstNumber, 40)}` : "", d.firm.qstNumber ? `TVQ/QST : ${clean(d.firm.qstNumber, 40)}` : ""].filter(Boolean);
  for (const t of firmLines) { doc.text(t, L, leftY, { width: 290 }); leftY = doc.y; }
  doc.fillColor(color).font("Helvetica-Bold").fontSize(22).text(title, 340, y, { width: R - 340, align: "right" });
  doc.fillColor("#222").font("Helvetica").fontSize(10);
  const meta: [string, string][] = [["Numero", clean(d.number, 40)], ["Date", fdate(d.issueDate)]];
  if (d.kind === "invoice" && d.dueDate) meta.push(["Echeance", fdate(d.dueDate)]);
  if (d.poNumber) meta.push(["Bon de commande", clean(d.poNumber, 60)]);
  if (d.relatedNumber) meta.push(["Facture visee", clean(d.relatedNumber, 40)]);
  let my = y + 30;
  for (const [k, v] of meta) { doc.fillColor("#777").font("Helvetica").text(k, 340, my, { width: 100 }); doc.fillColor("#111").font("Helvetica-Bold").text(v, 440, my, { width: R - 440, align: "right" }); my += 15; }
  doc.font("Helvetica");
  const st = STATUS[d.status];
  if (st) { doc.fillColor("#b91c1c").font("Helvetica-Bold").fontSize(12).text(st, 340, my + 2, { width: R - 340, align: "right" }); my += 18; }
  y = Math.max(leftY, my) + 14;
  doc.moveTo(L, y).lineTo(R, y).lineWidth(1.5).strokeColor(color).stroke();
  y += 14;

  // ---- Bill to
  doc.fillColor("#777").font("Helvetica").fontSize(9).text(d.kind === "credit" ? "CREDIT A" : "FACTURE A", L, y);
  doc.fillColor("#111").font("Helvetica-Bold").fontSize(12).text(clean(d.client.name, 200), L, y + 12, { width: 300 });
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  const addr = [clean(d.client.address, 200), [d.client.city, d.client.province, d.client.postalCode].map((x) => clean(x, 80)).filter(Boolean).join(", ")].filter(Boolean);
  for (const a of addr) doc.text(a, L, doc.y, { width: 300 });
  y = doc.y + 8;
  if (d.reason) { doc.fillColor("#777").fontSize(9).text("MOTIF", L, y); doc.fillColor("#222").fontSize(10).text(clean(d.reason, 500), L, doc.y, { width: W }); y = doc.y + 8; }
  y += 6;

  // ---- Lines table
  const col = { desc: L, qty: L + 300, rate: L + 360, amt: L + 440 };
  const header = (yy: number) => {
    doc.rect(L, yy, W, 20).fill(color);
    doc.fillColor("#fff").font("Helvetica-Bold").fontSize(9);
    doc.text("Description", col.desc + 6, yy + 6, { width: 285 });
    doc.text("Qte", col.qty, yy + 6, { width: 50, align: "right" });
    doc.text("Taux", col.rate, yy + 6, { width: 70, align: "right" });
    doc.text("Montant", col.amt, yy + 6, { width: R - col.amt - 6, align: "right" });
    return yy + 24;
  };
  y = header(y);
  doc.font("Helvetica").fontSize(9.5);
  for (const l of d.lines) {
    const desc = clean(l.description, 500);
    const h = Math.max(16, doc.heightOfString(desc, { width: 285 }) + 8);
    if (y + h > 690) { doc.addPage(); y = header(48); doc.font("Helvetica").fontSize(9.5); }
    doc.fillColor("#111").text(desc, col.desc + 6, y + 3, { width: 285 });
    doc.text(String(l.quantity), col.qty, y + 3, { width: 50, align: "right" });
    doc.text(fmt(l.unitPrice), col.rate, y + 3, { width: 70, align: "right" });
    doc.text(fmt(l.amount), col.amt, y + 3, { width: R - col.amt - 6, align: "right" });
    y += h;
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor("#ddd").stroke();
  }

  // ---- Totals
  if (y + 120 > 720) { doc.addPage(); y = 48; }
  y += 10;
  const row = (label: string, value: string, bold = false, big = false) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(big ? 12 : 10).fillColor("#111");
    doc.text(label, 340, y, { width: 130 }); doc.text(value, 470, y, { width: R - 470, align: "right" });
    y += big ? 20 : 15;
  };
  row("Sous-total", fmt(d.subtotal));
  row(`TPS/GST (${d.rates.gst}%)`, fmt(d.gst));
  row(`TVQ/QST (${d.rates.qst}%)`, fmt(d.qst));
  doc.moveTo(340, y).lineTo(R, y).lineWidth(1).strokeColor("#222").stroke(); y += 5;
  row(d.kind === "credit" ? "Total du credit" : "Total", fmt(d.total), true, true);
  if (d.kind === "invoice" && d.paid) row("Paye / credits appliques", `-${fmt(d.paid)}`);
  if (d.kind === "invoice" && d.balance !== undefined && d.status !== "draft" && d.status !== "void") row("Solde du", fmt(d.balance), true, true);

  // ---- Notes and footer
  if (d.notes) {
    y += 12;
    if (y + 60 > 720) { doc.addPage(); y = 48; }
    doc.fillColor("#777").font("Helvetica").fontSize(9).text("NOTES", L, y);
    doc.fillColor("#333").fontSize(9.5).text(clean(d.notes, 2000), L, doc.y + 2, { width: W });
  }
  if (d.firm.footer) doc.fillColor("#666").font("Helvetica").fontSize(8.5).text(clean(d.firm.footer, 600), L, doc.page.height - 60, { width: W, align: "center", height: 40 });
}
