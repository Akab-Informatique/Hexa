import { createHash } from "node:crypto";
import type pg from "pg";

// Client bill deposit and approval. The pure helpers (transitions, validation, hash chain, texts, file names) come first and are
// unit-tested; the DB writers at the bottom run inside the caller's transaction.

export type BillStatus = "draft" | "submitted" | "returned" | "refused" | "awaiting_second" | "approved" | "processing" | "filed" | "to_fix";
export type BillRole = "entry" | "approver" | "staff";
export type BillAction = "create" | "update" | "file_add" | "file_remove" | "lines" | "submit" | "auto_approve" | "approve" | "approve_first" | "refuse" | "return" | "processing" | "filed" | "to_fix" | "sharepoint_retry";

export const BILL_STATUSES: BillStatus[] = ["draft", "submitted", "returned", "refused", "awaiting_second", "approved", "processing", "filed", "to_fix"];
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_FILES_PER_BILL = 10;
export const COMMENT_MAX = 2000;

// ------------------------------------------------------------------ Transitions
interface Rule { from: BillStatus[]; roles: BillRole[]; to: BillStatus }
/** Who may do what from which status. approve's target is decided by approvalOutcome (second approval). */
export const TRANSITIONS: Partial<Record<BillAction, Rule>> = {
  submit: { from: ["draft", "returned"], roles: ["entry", "approver"], to: "submitted" },
  approve: { from: ["submitted", "to_fix", "awaiting_second"], roles: ["approver"], to: "approved" },
  refuse: { from: ["submitted", "to_fix", "awaiting_second"], roles: ["approver"], to: "refused" },
  return: { from: ["submitted", "to_fix", "awaiting_second"], roles: ["approver"], to: "returned" },
  processing: { from: ["approved"], roles: ["staff"], to: "processing" },
  filed: { from: ["approved", "processing"], roles: ["staff"], to: "filed" },
  to_fix: { from: ["approved", "processing"], roles: ["staff"], to: "to_fix" },
};

/** Target status of an action, or null when this role cannot do it from this status. */
export function nextStatus(action: BillAction, from: BillStatus, role: BillRole): BillStatus | null {
  const r = TRANSITIONS[action];
  return r && r.from.includes(from) && r.roles.includes(role) ? r.to : null;
}

/** Statuses in which a client role may edit fields, files and (approver) lines. Entry never touches a bill once sent. */
export const EDITABLE: Record<"entry" | "approver", BillStatus[]> = {
  entry: ["draft", "returned"],
  approver: ["draft", "returned", "submitted", "awaiting_second", "to_fix", "approved"],
};
export const canEdit = (role: BillRole, status: BillStatus) => role !== "staff" && EDITABLE[role].includes(status);

/** Status after a client edit: an approved (or half-approved) bill goes back to "submitted" and must be approved again. */
export const statusAfterEdit = (status: BillStatus): BillStatus => (status === "approved" || status === "awaiting_second" ? "submitted" : status);

export interface BillSettings { autoApproveBelow: number; secondApprovalAbove: number | null; allowSelfApproval: boolean; authorizePayment: boolean }

/** Auto-approval at submit: only when the client set a threshold and the total is known and under it. */
export const autoApproves = (s: BillSettings, totalCents: number | null) => s.autoApproveBelow > 0 && totalCents != null && totalCents < s.autoApproveBelow;

/** What an approver's click does: refuse (self / same person twice), park in awaiting_second, or finish. */
export function approvalOutcome(s: BillSettings, bill: { status: BillStatus; totalCents: number | null; createdBy: string | null; approvedBy: string | null }, approverId: string):
  { error: string } | { status: "approved" | "awaiting_second"; second: boolean } {
  if (!s.allowSelfApproval && bill.createdBy === approverId) return { error: "self_approval_forbidden" };
  const needsSecond = s.secondApprovalAbove != null && (bill.totalCents ?? 0) > s.secondApprovalAbove;
  if (!needsSecond) return { status: "approved", second: false };
  if (bill.status === "awaiting_second") {
    if (bill.approvedBy === approverId) return { error: "second_approver_must_differ" };
    return { status: "approved", second: true };
  }
  return { status: "awaiting_second", second: false };
}

// ------------------------------------------------------------------ Validation
export interface BillForCheck { vendor: string | null; number: string | null; billDate: string | null; totalCents: number | null }
export interface LineForCheck { centreId: string | null; accountId: string | null; amountCents: number }

/** Error codes that stop an approval (empty = fine). `allowed` holds "centreId:accountId" pairs offered by the client's chart. */
export function validateApproval(bill: BillForCheck, lines: LineForCheck[], allowed: ReadonlySet<string>, fileCount: number): string[] {
  const e: string[] = [];
  if (!bill.vendor?.trim()) e.push("vendor_required");
  if (!bill.number?.trim()) e.push("number_required");
  if (!bill.billDate) e.push("date_required");
  if (bill.totalCents == null || bill.totalCents <= 0) e.push("total_required");
  if (fileCount < 1) e.push("file_required");
  if (!lines.length) e.push("lines_required");
  for (const l of lines) {
    if (!l.centreId) e.push("line_centre_required");
    else if (!l.accountId) e.push("line_account_required");
    else if (!allowed.has(`${l.centreId}:${l.accountId}`)) e.push("line_account_not_allowed");
    if (!Number.isSafeInteger(l.amountCents) || l.amountCents <= 0) e.push("line_amount_invalid");
  }
  if (bill.totalCents != null && lines.length && lines.reduce((n, l) => n + l.amountCents, 0) !== bill.totalCents) e.push("lines_sum_mismatch");
  return [...new Set(e)];
}

// ------------------------------------------------------------------ Texts
/** 123456 -> "1 234,56 $" (cents in, French Canadian format, plain spaces so it is safe in file names). */
export function formatMoney(cents: number): string {
  const neg = cents < 0, abs = Math.abs(Math.round(cents));
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${neg ? "-" : ""}${whole},${String(abs % 100).padStart(2, "0")} $`;
}

/** The sentence the approver ticks. The same text is stored in the event as proof of what was agreed. */
export function confirmationText(o: { totalCents: number; authorizePayment: boolean; firm?: string }): string {
  const firm = o.firm || "A Bezeau";
  const amount = formatMoney(o.totalCents);
  return o.authorizePayment
    ? `J'approuve cette facture de ${amount} et sa répartition, et j'autorise ${firm} à la classer dans la comptabilité et à la payer en mon nom.`
    : `J'approuve cette facture de ${amount} et sa répartition, et j'autorise ${firm} à la classer dans la comptabilité.`;
}

/** "iPhone – Safari", "Windows – Chrome", "Android – Chrome", "Mac – Safari"... from a User-Agent (label only, never trusted). */
export function deviceLabel(ua: string | null | undefined): string {
  const u = ua ?? "";
  if (!u) return "Inconnu";
  const os = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac OS X|Macintosh/.test(u) ? "Mac" : /CrOS/.test(u) ? "ChromeOS" : /Linux/.test(u) ? "Linux" : "Autre";
  const browser = /EdgA?\/|Edg\//.test(u) ? "Edge" : /OPR\/|Opera/.test(u) ? "Opera" : /Firefox\/|FxiOS\//.test(u) ? "Firefox" : /CriOS\/|Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "Navigateur inconnu";
  return `${os} – ${browser}`;
}

// ------------------------------------------------------------------ Hash chain
export const GENESIS_HASH = "0".repeat(64);

/** JSON with sorted keys and no undefined, so the same data always gives the same bytes (jsonb reorders keys). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export interface EventFields {
  billId: string; at: string; userId: string | null; userName: string | null; userEmail: string | null; role: string | null; action: string;
  comment: string | null; ip: string | null; userAgent: string | null; device: string | null; mfa: boolean | null; snapshot: unknown; confirmation: string | null;
}
export const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const eventHash = (prevHash: string, f: EventFields) => sha256Hex(prevHash + canonicalJson(f));

/** Recomputes a whole chain (rows ordered by id). Returns the id of the first broken event, or null when intact. */
export function verifyChain(rows: { id: number; prevHash: string; hash: string; fields: EventFields }[]): { ok: boolean; brokenAt: number | null } {
  let prev = GENESIS_HASH;
  for (const r of rows) {
    if (r.prevHash !== prev || eventHash(prev, r.fields) !== r.hash) return { ok: false, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, brokenAt: null };
}

// ------------------------------------------------------------------ File checks and names
export type FileKind = { mime: "application/pdf" | "image/jpeg" | "image/png"; ext: "pdf" | "jpg" | "png" };
/** Magic bytes decide, never the declared type or the extension. */
export function sniffFile(b: Buffer): FileKind | null {
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: "image/png", ext: "png" };
  return null;
}

/** Removes what SharePoint refuses (" * : < > ? / \ |) and control characters; no leading/trailing dots or spaces. */
export function spSafe(s: string, max = 120): string {
  return s.replace(/[\u0000-\u001f"*:<>?/\\|]/g, "-").replace(/\s+/g, " ").replace(/-{2,}/g, "-").trim().replace(/^[. ]+|[. ]+$/g, "").slice(0, max).trim();
}

const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
/** "Factures fournisseurs/2026/11 – Novembre" (under the client's root). */
export function spFolder(billDate: string): string {
  const [y, m] = billDate.split("-");
  const mi = Math.min(12, Math.max(1, Number(m) || 1));
  return `Factures fournisseurs/${y}/${String(mi).padStart(2, "0")} – ${MONTHS[mi - 1]}`;
}

/** "2026-11-14 – Telus – F12345 – 1 234,56 $.pdf"; extra files of one bill get " (2)", " (3)"... */
export function spFileName(o: { billDate: string; vendor: string; number: string; totalCents: number; ext: string; index?: number }): string {
  const idx = o.index && o.index > 0 ? ` (${o.index + 1})` : "";
  return `${o.billDate} – ${spSafe(o.vendor, 60)} – ${spSafe(o.number, 40)} – ${formatMoney(o.totalCents)}${idx}.${spSafe(o.ext, 5).toLowerCase()}`;
}
export const spSheetName = (o: { billDate: string; vendor: string; number: string; totalCents: number }) =>
  `${o.billDate} – ${spSafe(o.vendor, 60)} – ${spSafe(o.number, 40)} – ${formatMoney(o.totalCents)} – fiche d'approbation.pdf`;

// ------------------------------------------------------------------ Database writers (inside the caller's transaction)
export interface Actor { id: string | null; name: string; email: string; role: BillRole; ip: string; userAgent: string; mfa: boolean }

/** Full picture of the bill at this moment: what exactly was agreed. Read inside the transaction, after the change. */
export async function billSnapshot(db: pg.PoolClient, billId: string): Promise<Record<string, unknown>> {
  const b = (await db.query("select * from bills where id = $1", [billId])).rows[0];
  const lines = (await db.query(
    `select l.amount_cents, c.code as centre_code, c.name as centre_name, a.number as account_number, a.description as account_description
       from bill_lines l join bill_centres c on c.id = l.centre_id join bill_accounts a on a.id = l.account_id where l.bill_id = $1 order by l.sort, l.id`, [billId])).rows;
  const files = (await db.query("select id, name, mime, size, sha256 from bill_files where bill_id = $1 order by created_at, id", [billId])).rows;
  return {
    bill: {
      status: b.status, title: b.title, vendor: b.vendor, number: b.number, billDate: b.bill_date, totalCents: b.total_cents == null ? null : Number(b.total_cents),
      gstCents: b.gst_cents == null ? null : Number(b.gst_cents), qstCents: b.qst_cents == null ? null : Number(b.qst_cents),
      paymentMode: b.payment_mode, note: b.note, version: b.version, createdBy: b.created_by, approvedBy: b.approved_by, secondApprovedBy: b.second_approved_by,
    },
    lines: lines.map((l) => ({ centreCode: l.centre_code, centreName: l.centre_name, accountNumber: l.account_number, accountDescription: l.account_description, amountCents: Number(l.amount_cents) })),
    files: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, sha256: f.sha256 })),
  };
}

/** Appends one event to the bill's chain. Locks the bill row so two writers cannot fork the chain. */
export async function appendBillEvent(db: pg.PoolClient, billId: string, action: BillAction | string, actor: Actor, extra: { comment?: string | null; confirmation?: string | null } = {}): Promise<void> {
  await db.query("select 1 from bills where id = $1 for update", [billId]);
  const prev = (await db.query("select hash from bill_events where bill_id = $1 order by id desc limit 1", [billId])).rows[0]?.hash ?? GENESIS_HASH;
  const f: EventFields = {
    billId, at: new Date().toISOString(), userId: actor.id, userName: actor.name, userEmail: actor.email, role: actor.role, action,
    comment: extra.comment?.slice(0, COMMENT_MAX) ?? null, ip: actor.ip, userAgent: actor.userAgent.slice(0, 200), device: deviceLabel(actor.userAgent), mfa: actor.mfa,
    snapshot: await billSnapshot(db, billId), confirmation: extra.confirmation ?? null,
  };
  await db.query(
    `insert into bill_events (bill_id, at, user_id, user_name, user_email, role, action, comment, ip, user_agent, device, mfa, snapshot, confirmation, prev_hash, hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)`,
    [billId, f.at, f.userId, f.userName, f.userEmail, f.role, f.action, f.comment, f.ip, f.userAgent, f.device, f.mfa, JSON.stringify(f.snapshot), f.confirmation, prev, eventHash(prev, f)]);
}

/** Recomputes a stored chain from the database. */
export async function verifyBillChain(db: pg.Pool | pg.PoolClient, billId: string) {
  const rows = (await db.query("select * from bill_events where bill_id = $1 order by id", [billId])).rows;
  return { events: rows.length, ...verifyChain(rows.map((r) => ({
    id: Number(r.id), prevHash: r.prev_hash, hash: r.hash,
    fields: { billId: r.bill_id, at: new Date(r.at).toISOString(), userId: r.user_id, userName: r.user_name, userEmail: r.user_email, role: r.role, action: r.action, comment: r.comment, ip: r.ip, userAgent: r.user_agent, device: r.device, mfa: r.mfa, snapshot: r.snapshot, confirmation: r.confirmation },
  }))) };
}

/** A stored file as a safe response: type from magic bytes at upload, never sniffed, never cached, never allowed to run anything. */
export function billFileResponse(f: { name: string; mime: string; data_b64: string }): Response {
  const pdf = f.mime === "application/pdf";
  const safeName = f.name.replace(/[\u0000-\u001f"\\/]/g, "_").slice(0, 200);
  return new Response(new Uint8Array(Buffer.from(f.data_b64, "base64")), { headers: {
    "content-type": f.mime,
    "x-content-type-options": "nosniff",
    // A sandboxed PDF will not open in Chrome's viewer; a PDF has no script surface here, so it only gets a locked-down policy.
    "content-security-policy": pdf ? "default-src 'none'; object-src 'self'" : "default-src 'none'; sandbox",
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "cache-control": "private, no-store",
  } });
}

/** Runs fn in one transaction on its own connection. */
export async function inTx<T>(pool: pg.Pool, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const r = await fn(db);
    await db.query("commit");
    return r;
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    throw e;
  } finally { db.release(); }
}

/** Marks the bill as waiting for SharePoint; the push (lib/billSharePoint.ts) runs right after the transaction commits, then every 15 minutes for failures. */
export async function enqueueSharePoint(db: pg.Pool | pg.PoolClient, billId: string): Promise<void> {
  await db.query("update bills set sp_status = 'pending', sp_attempts = 0, sp_error = null, updated_at = now() where id = $1", [billId]);
}
