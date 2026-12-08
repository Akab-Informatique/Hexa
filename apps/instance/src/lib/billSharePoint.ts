import { pool } from "../db.ts";
import { cleanPath, getProvider, joinPath, SpError, type Provider } from "./sharepoint.ts";
import { sha256Hex, spFileName, spFolder, spSheetName } from "./bills.ts";
import { billSheetPdf } from "./billSheetPdf.ts";

// Pushes an approved bill (its files and its approval sheet) to the client's SharePoint folder:
//   <sp_root>/Factures fournisseurs/<YYYY>/<MM – Mois>/<date – vendor – number – total>.<ext>
// Never blocks an approval: any failure is stored in bills.sp_error and retried by the 15-minute tick with a growing delay.
// Old files are never deleted: a new approved version uploads under its own name next to the old ones.

export const MAX_ATTEMPTS = 10;
/** Minutes to wait after attempt n (1-based) before the next one: 15, 30, 60, 120... capped at 12 hours. */
export const backoffMinutes = (attempts: number) => Math.min(15 * 2 ** Math.max(0, attempts - 1), 12 * 60);

const inFlight = new Set<string>();
const msg = (e: unknown) => (e instanceof SpError ? e.message : e instanceof Error ? e.message : "unknown error").replace(/[\u0000-\u001f]/g, " ").slice(0, 300);

/** Creates every missing folder of `path` (a 409 means it already exists). */
async function ensureFolders(p: Provider, drive: string, path: string, known: Set<string>) {
  let parent = "";
  for (const seg of cleanPath(path).split("/")) {
    const full = joinPath(parent, seg);
    if (!known.has(full)) {
      try { await p.mkdir(drive, parent, seg); } catch (e) { if (!(e instanceof SpError && e.status === 409)) throw e; }
      known.add(full);
    }
    parent = full;
  }
}

export type PushResult = "done" | "error" | "none" | "skipped";

/** One push attempt for one bill. Returns what happened; the bill row holds the details. */
export async function pushBill(billId: string): Promise<PushResult> {
  if (inFlight.has(billId)) return "skipped";
  inFlight.add(billId);
  try {
    const b = (await pool.query("select * from bills where id = $1", [billId])).rows[0];
    if (!b || !["pending", "error"].includes(b.sp_status) || !["approved", "processing", "filed"].includes(b.status)) return "skipped";
    const s = (await pool.query("select sp_drive, sp_root from client_bill_settings where client_id = $1", [b.client_id])).rows[0];
    if (!s?.sp_drive?.trim() || !s?.sp_root?.trim()) {
      await pool.query("update bills set sp_status = 'none', sp_error = $2, updated_at = now() where id = $1", [billId, "SharePoint n'est pas réglé pour ce client (bibliothèque ou dossier racine manquant)."]);
      return "none";
    }
    await pool.query("update bills set sp_attempts = sp_attempts + 1, updated_at = now() where id = $1", [billId]);
    try {
      const p = await getProvider();
      if (!p) throw new SpError(409, "SharePoint n'est pas connecté (intégration absente ou désactivée)");
      if (!b.bill_date || !b.vendor || !b.number || b.total_cents == null) throw new SpError(400, "Facture incomplète : impossible de nommer les fichiers");
      const drive = s.sp_drive.trim();
      const date = b.bill_date instanceof Date ? b.bill_date.toISOString().slice(0, 10) : String(b.bill_date).slice(0, 10);
      const info = { billDate: date, vendor: String(b.vendor), number: String(b.number), totalCents: Number(b.total_cents) };
      const folder = joinPath(cleanPath(s.sp_root), spFolder(date));
      await ensureFolders(p, drive, folder, new Set());
      const paths: string[] = [];
      const files = (await pool.query("select name, data_b64, sha256 from bill_files where bill_id = $1 order by created_at, id", [billId])).rows;
      for (const [i, f] of files.entries()) {
        const buf = Buffer.from(f.data_b64, "base64");
        if (sha256Hex(buf) !== f.sha256) throw new SpError(500, `Le fichier « ${f.name} » ne correspond plus à son empreinte : envoi arrêté`);
        const ext = /\.([A-Za-z0-9]{1,5})$/.exec(f.name)?.[1] ?? "pdf";
        const name = spFileName({ ...info, ext, index: i });
        await p.uploadLarge(drive, folder, name, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
        paths.push(joinPath(folder, name));
      }
      const sheet = await billSheetPdf(billId);
      if (!sheet) throw new SpError(404, "Facture introuvable");
      const prev: string[] = Array.isArray(b.sp_paths) ? b.sp_paths : [];
      // A sheet from an earlier approval of this bill stays where it is: a new approval writes "... (2).pdf", "(3)"...
      const baseSheet = spSheetName(info);
      let sheetName = baseSheet;
      for (let n = 2; prev.includes(joinPath(folder, sheetName)); n++) sheetName = baseSheet.replace(/\.pdf$/, ` (${n}).pdf`);
      await p.uploadLarge(drive, folder, sheetName, sheet.buffer.slice(sheet.byteOffset, sheet.byteOffset + sheet.byteLength) as ArrayBuffer);
      paths.push(joinPath(folder, sheetName));
      await pool.query("update bills set sp_status = 'done', sp_error = null, sp_paths = $2::jsonb, updated_at = now() where id = $1 and sp_status in ('pending','error')",
        [billId, JSON.stringify([...new Set([...prev, ...paths])])]);
      return "done";
    } catch (e) {
      await pool.query("update bills set sp_status = 'error', sp_error = $2, updated_at = now() where id = $1 and sp_status in ('pending','error')", [billId, msg(e)]);
      return "error";
    }
  } finally { inFlight.delete(billId); }
}

/** Fire and forget, after the approval transaction committed. */
export const kickSharePoint = (billId: string) => { void pushBill(billId).catch((e) => console.error("[bill-sharepoint]", msg(e))); };

/** Every 15 minutes: pending bills now, failed ones once their backoff has passed (and fewer than MAX_ATTEMPTS tries). */
export async function sharePointTick(): Promise<number> {
  const rows = (await pool.query(
    `select id from bills
      where status in ('approved','processing','filed')
        and (sp_status = 'pending' or (sp_status = 'error' and sp_attempts < $1
              and updated_at < now() - make_interval(mins => least(15 * power(2, greatest(sp_attempts - 1, 0)), 720)::int)))
      order by updated_at limit 25`, [MAX_ATTEMPTS])).rows;
  let done = 0;
  for (const r of rows) if ((await pushBill(r.id)) === "done") done++;
  return done;
}
