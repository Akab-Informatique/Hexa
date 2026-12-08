import PDFDocument from "pdfkit";
import { pool } from "../db.ts";
import * as license from "../license.ts";
import { clean } from "./pdfDoc.ts";
import { formatMoney, verifyBillChain } from "./bills.ts";

// The approval sheet ("fiche d'approbation"): one PDF that says who approved which bill, how it was split, with which files (sha256) and the
// whole event log, so it can be kept next to the filed bill. Everything is read from the database at the moment of the call.

const PAY: Record<string, string> = { to_pay: "À payer", paid: "Payé", credit_card: "Carte de crédit" };
const ROLE: Record<string, string> = { entry: "Saisie", approver: "Approbateur", staff: "Cabinet" };
const ACTION: Record<string, string> = {
  create: "Création", update: "Modification", file_add: "Fichier ajouté", file_remove: "Fichier retiré", lines: "Répartition enregistrée", submit: "Soumission",
  auto_approve: "Approbation automatique", approve: "Approbation", approve_first: "Première approbation", refuse: "Refus", return: "Retour à la saisie",
  processing: "Prise en charge par le cabinet", filed: "Classée", to_fix: "À corriger (cabinet)", sharepoint_retry: "Relance SharePoint",
};
const STATUS: Record<string, string> = { draft: "Brouillon", submitted: "Soumise", returned: "Retournée", refused: "Refusée", awaiting_second: "En attente d'une seconde approbation", approved: "Approuvée", processing: "En traitement", filed: "Classée", to_fix: "À corriger" };

/** "2026-12-08 14:03:22" in Quebec time. */
export function quebecDateTime(d: Date | string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`;
}
const dateOnly = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").slice(0, 10));
const money = (v: unknown) => (v == null ? "-" : formatMoney(Number(v)));

export interface SheetData {
  firm: string; clientName: string; bill: Record<string, unknown>;
  lines: { centre_code: string; centre_name: string; account_number: string; account_description: string; amount_cents: string | number }[];
  files: { name: string; size: number; sha256: string }[];
  events: Record<string, unknown>[];
  chain: { ok: boolean; brokenAt: number | null; events: number };
}

export async function loadSheetData(billId: string): Promise<SheetData | null> {
  const bill = (await pool.query("select b.*, c.name as client_name from bills b join clients c on c.id = b.client_id where b.id = $1", [billId])).rows[0];
  if (!bill) return null;
  const lines = (await pool.query(
    `select l.amount_cents, ce.code as centre_code, ce.name as centre_name, a.number as account_number, a.description as account_description
       from bill_lines l join bill_centres ce on ce.id = l.centre_id join bill_accounts a on a.id = l.account_id where l.bill_id = $1 order by l.sort, l.id`, [billId])).rows;
  const files = (await pool.query("select name, size, sha256 from bill_files where bill_id = $1 order by created_at, id", [billId])).rows;
  const events = (await pool.query("select at, user_name, user_email, role, action, comment, ip, device, mfa, confirmation, hash from bill_events where bill_id = $1 order by id", [billId])).rows;
  const chain = await verifyBillChain(pool, billId);
  return { firm: license.current().branding.appName, clientName: bill.client_name, bill, lines, files, events, chain: { ok: chain.ok, brokenAt: chain.brokenAt, events: chain.events } };
}

export async function billSheetPdf(billId: string): Promise<Buffer | null> {
  const d = await loadSheetData(billId);
  return d ? renderSheet(d) : null;
}

export function renderSheet(d: SheetData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const b = d.bill;
    const doc = new PDFDocument({ size: "LETTER", margin: 42, bufferPages: true, info: { Title: clean(`Fiche d'approbation - ${b.vendor ?? ""} ${b.number ?? ""}`, 120), Producer: "Hexa", Creator: "Hexa" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const L = 42, W = doc.page.width - 84;
    const bottom = () => doc.page.height - 60;
    const need = (h: number) => { if (doc.y + h > bottom()) doc.addPage(); };
    const h2 = (t: string) => { need(40); doc.moveDown(0.8); doc.font("Helvetica-Bold").fontSize(11).fillColor("#222").text(clean(t, 120), L, doc.y, { width: W }); doc.moveTo(L, doc.y + 1).lineTo(L + W, doc.y + 1).strokeColor("#bbb").lineWidth(0.5).stroke(); doc.moveDown(0.4); };
    const kv = (k: string, v: string) => {
      const txt = clean(v || "-", 400);
      doc.font("Helvetica").fontSize(9.5);
      const h = Math.max(doc.heightOfString(txt, { width: W - 130 }), 12);
      need(h + 3);
      const y = doc.y;
      doc.font("Helvetica-Bold").fillColor("#555").text(clean(k, 40), L, y, { width: 125 });
      doc.font("Helvetica").fillColor("#111").text(txt, L + 130, y, { width: W - 130 });
      doc.y = y + h + 3;
    };

    doc.font("Helvetica-Bold").fontSize(16).fillColor("#111").text(clean(d.firm, 80), L, 42, { width: W });
    doc.font("Helvetica").fontSize(12).fillColor("#444").text("Fiche d'approbation de facture fournisseur", L, doc.y, { width: W });
    doc.fontSize(9).fillColor("#777").text(`Générée le ${quebecDateTime(new Date())} (heure du Québec)`, L, doc.y + 2, { width: W });

    h2("Facture");
    kv("Client", d.clientName);
    kv("Titre", String(b.title ?? ""));
    kv("Fournisseur", String(b.vendor ?? ""));
    kv("Numéro de facture", String(b.number ?? ""));
    kv("Date de la facture", b.bill_date ? dateOnly(b.bill_date) : "");
    kv("Total", money(b.total_cents));
    kv("TPS", money(b.gst_cents));
    kv("TVQ", money(b.qst_cents));
    kv("Mode de paiement", PAY[String(b.payment_mode)] ?? "");
    kv("Statut", STATUS[String(b.status)] ?? String(b.status));
    kv("Version", String(b.version));
    if (b.note) kv("Note", String(b.note));

    h2("Répartition");
    const cols = [{ x: L, w: 170, t: "Centre" }, { x: L + 175, w: 240, t: "Compte" }, { x: L + 420, w: W - 420, t: "Montant" }];
    const row = (cells: string[], bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      const hs = cells.map((c, i) => doc.heightOfString(clean(c, 200), { width: cols[i]!.w }));
      const h = Math.max(...hs, 11);
      need(h + 4);
      const y = doc.y;
      cells.forEach((c, i) => doc.fillColor("#111").text(clean(c, 200), cols[i]!.x, y, { width: cols[i]!.w, align: i === 2 ? "right" : "left" }));
      doc.y = y + h + 3;
    };
    row(cols.map((c) => c.t), true);
    if (!d.lines.length) row(["(aucune ligne)", "", ""]);
    for (const l of d.lines) row([`${l.centre_code} - ${l.centre_name}`, `${l.account_number} - ${l.account_description}`, formatMoney(Number(l.amount_cents))]);
    if (d.lines.length) row(["", "Total réparti", formatMoney(d.lines.reduce((n, l) => n + Number(l.amount_cents), 0))], true);

    h2("Fichiers joints");
    if (!d.files.length) kv("", "(aucun)");
    for (const f of d.files) {
      need(26);
      doc.font("Helvetica").fontSize(9).fillColor("#111").text(clean(`${f.name} (${Math.max(1, Math.round(f.size / 1024))} Ko)`, 200), L, doc.y, { width: W });
      doc.font("Courier").fontSize(7.5).fillColor("#555").text(`sha256 ${f.sha256}`, L, doc.y, { width: W });
      doc.moveDown(0.3);
    }

    h2("Journal des événements (heure du Québec)");
    for (const [i, e] of d.events.entries()) {
      const head = `${i + 1}. ${quebecDateTime(e.at as string)}  -  ${ACTION[String(e.action)] ?? String(e.action)}`;
      const who = `${e.user_name ?? "?"} <${e.user_email ?? "?"}>  -  rôle : ${ROLE[String(e.role)] ?? String(e.role ?? "?")}`;
      const dev = `Appareil : ${e.device ?? "?"}   IP : ${e.ip ?? "?"}   Double authentification : ${e.mfa ? "oui" : "non"}`;
      doc.font("Helvetica").fontSize(8.5);
      const parts = [clean(who, 300), clean(dev, 300)];
      if (e.comment) parts.push(`Commentaire : ${clean(e.comment, 600)}`);
      if (e.confirmation) parts.push(`Confirmation : ${clean(e.confirmation, 600)}`);
      const h = 12 + parts.reduce((n, p) => n + doc.heightOfString(p, { width: W - 12 }) + 1, 0);
      need(h + 6);
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#111").text(clean(head, 200), L, doc.y, { width: W });
      doc.font("Helvetica").fontSize(8.5).fillColor("#333");
      for (const p of parts) doc.text(p, L + 12, doc.y, { width: W - 12 });
      doc.moveDown(0.4);
    }

    h2("Vérification de l'intégrité du journal");
    need(40);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(d.chain.ok ? "#166534" : "#b91c1c")
      .text(d.chain.ok ? `Chaîne vérifiée : ${d.chain.events} événement(s), aucune altération détectée.` : `CHAÎNE ROMPUE à l'événement nº ${d.chain.brokenAt} : le journal a été modifié.`, L, doc.y, { width: W });
    doc.font("Helvetica").fontSize(8).fillColor("#666").text("Chaque événement porte l'empreinte SHA-256 du précédent et de son propre contenu ; la base de données refuse de modifier ou d'effacer un événement.", L, doc.y + 2, { width: W });

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(8).fillColor("#888").text(`${clean(d.firm, 60)} - fiche d'approbation - page ${i + 1} / ${range.count}`, L, doc.page.height - 34, { width: W, align: "center", lineBreak: false });
    }
    doc.end();
  });
}
