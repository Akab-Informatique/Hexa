// Excel time import: analyze and preview write nothing; commit is one transaction, re-read from the database before it is kept; undoable.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import type { AnalyzeResult, CommitResult, ImportBatch, ImportPlan } from "@hexa/shared/timeImport";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { ImportError, MAX_XLSX_BYTES } from "../lib/billImport.ts";
import { timeRateSql } from "../lib/hourlyRate.ts";
import { billTimeEntries } from "../lib/timeBilling.ts";
import {
  buildPreview, clientCandidates, defaultService, nameMatches, parseTimeSheet, resolvePlan, userCandidates,
  type Context, type Parsed, type Resolution,
} from "../lib/timeImport.ts";
import { auth, body, fail, isUuid } from "./util.ts";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };
class Refused extends Error { constructor(public status: number, public code: string, public extra?: object) { super(code); } }

export const timeImportRoutes = new Hono<Env>();
timeImportRoutes.onError((e, c) => {
  if (e instanceof Refused) return fail(c, e.status, e.code, e.extra);
  if (e instanceof ImportError) return fail(c, 400, e.code);
  throw e;
});
const manage = requirePermission("accounting.approvals.manage");

// ------------------------------------------------------------------ Input
const uuid = z.string().uuid();
const Name = z.string().max(500);
const RowKey = z.string().regex(/^\d{1,5}$/);
const Target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("client"), id: uuid }).strict(),
  z.object({ kind: z.literal("internal") }).strict(),
  z.object({ kind: z.literal("skip") }).strict(),
  z.object({ kind: z.literal("per_row") }).strict(),
]);
export const PlanInput = z.object({
  clients: z.record(Name, Target),
  employees: z.record(Name, uuid),
  services: z.array(z.object({ service: Name, title: z.string().trim().min(1).max(200), taskType: z.enum(["standard", "impot"]) }).strict()).max(500),
  rowClients: z.record(RowKey, Target),
  rowDecisions: z.record(RowKey, z.enum(["import", "import_unbilled", "import_billed", "skip"])),
  includeBilled: z.boolean(),
}).strict();
const FileInput = z.object({ fileName: z.string().min(1).max(200), fileB64: z.string().min(1).max(Math.ceil(MAX_XLSX_BYTES / 3) * 4 + 4) });
const PreviewInput = FileInput.extend({ plan: PlanInput });
const CommitInput = PreviewInput.extend({ sha256: z.string().regex(/^[0-9a-f]{64}$/), confirm: z.object({ rows: z.number().int().min(0), portalHours: z.number().min(0) }).strict() });

function parseFile(fileB64: string): Parsed {
  const data = Buffer.from(fileB64, "base64");
  if (data.length > MAX_XLSX_BYTES) throw new Refused(413, "xlsx_too_large");
  return parseTimeSheet(data);
}

// ------------------------------------------------------------------ What the database knows
async function options(db: Db) {
  const clients = (await db.query("select id, name, legal_name, client_type, status from clients order by lower(name)")).rows
    .map((r) => ({ id: r.id as string, name: r.name as string, legalName: r.legal_name as string, clientType: r.client_type as "business" | "individual", status: r.status as string }));
  const users = (await db.query("select id, name, active from users where kind = 'staff' order by lower(name)")).rows
    .map((r) => ({ id: r.id as string, name: r.name as string, active: Boolean(r.active) }));
  return { clients, users };
}

async function importedPrints(db: Db, parsed: Parsed): Promise<Map<string, string>> {
  const r = await db.query("select fingerprint, entry_id from time_import_rows where active and fingerprint = any($1::text[])", [parsed.rows.map((x) => x.fingerprint)]);
  return new Map(r.rows.map((x) => [x.fingerprint as string, x.entry_id as string]));
}

async function context(db: Db, parsed: Parsed, plan: ImportPlan): Promise<Context> {
  const { clients, users } = await options(db);
  const dates = [...new Set(parsed.rows.map((r) => r.date).filter(Boolean))];
  const portal = (await db.query("select id, user_id, work_date::text as work_date, client_id, minutes from timesheet_entries where user_id = any($1::uuid[]) and work_date = any($2::date[])",
    [[...new Set(Object.values(plan.employees))], dates])).rows
    .map((r) => ({ id: r.id as string, userId: r.user_id as string, date: r.work_date as string, clientId: r.client_id as string | null, minutes: Number(r.minutes) }));
  return { clients, users, imported: await importedPrints(db, parsed), portal };
}

/** The same rate rule as billing, for new tasks without a rate of their own. */
async function ratesFor(db: Db, res: Resolution): Promise<Map<string, { rate: number; source: string }>> {
  const rate = timeRateSql("x.cid");
  const ids = [...new Set(res.entries.filter((e) => e.group === "toBill").map((e) => e.clientId!))];
  const r = await db.query(`select x.cid, ${rate.rate} as rate, ${rate.source} as source from unnest($1::uuid[]) as x(cid)`, [ids]);
  return new Map(r.rows.map((x) => [x.cid as string, { rate: Number(x.rate), source: x.source as string }]));
}

// ------------------------------------------------------------------ Analyze and preview (read only)
timeImportRoutes.post("/analyze", manage, async (c) => {
  const d = await body(c, FileInput);
  const parsed = parseFile(d.fileB64);
  const { clients, users } = await options(pool);
  const saved = (await pool.query("select kind, name_key, target_id from time_import_aliases")).rows;
  const aliasMap = (kind: string) => new Map<string, string>(saved.filter((a) => a.kind === kind).map((a) => [a.name_key, a.target_id]));
  const done = await importedPrints(pool, parsed);
  const rows = parsed.rows.map(({ fingerprint, ...r }) => (done.has(fingerprint) ? { ...r, issues: [...r.issues, "already_imported" as const] } : r));
  const services = new Map<string, number>();
  for (const r of rows) services.set(r.service, (services.get(r.service) ?? 0) + 1);
  const previous = (await pool.query("select i.id, i.created_at, u.name from time_imports i left join users u on u.id = i.created_by where i.sha256 = $1 and i.undone_at is null order by i.created_at desc limit 1", [parsed.sha256])).rows[0];
  const result: AnalyzeResult = {
    sha256: parsed.sha256, fileName: d.fileName, rows, ignoredRows: parsed.ignoredRows, totalHours: parsed.totalHours, fileTotalHours: parsed.fileTotalHours,
    clients: nameMatches(rows, "client", clientCandidates(clients), aliasMap("client")),
    employees: nameMatches(rows, "employee", userCandidates(users), aliasMap("employee")),
    services: [...services].map(([service, n]) => ({ ...defaultService(service), rows: n })),
    clientOptions: clients.map(({ legalName: _l, ...o }) => o), userOptions: users,
    previousImport: previous ? { id: previous.id, at: new Date(previous.created_at).toISOString(), by: previous.name ?? "" } : null,
  };
  return c.json(result);
});

timeImportRoutes.post("/preview", manage, async (c) => {
  const d = await body(c, PreviewInput);
  const parsed = parseFile(d.fileB64);
  const ctx = await context(pool, parsed, d.plan);
  const res = resolvePlan(parsed, d.plan, ctx);
  return c.json(buildPreview(res, ctx.clients, await ratesFor(pool, res)));
});

// ------------------------------------------------------------------ Commit
async function inTransaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("select pg_advisory_xact_lock(hashtext('time_import'))");
    const out = await fn(db);
    await db.query("commit");
    return out;
  } catch (e) { await db.query("rollback").catch(() => undefined); throw e; } finally { db.release(); }
}

const historySql = (action: "create" | "delete", column: "before" | "after") =>
  `insert into timesheet_entry_history (entry_id, user_id, actor_id, action, ${column})
   select e.id, e.user_id, $2, '${action}', jsonb_build_object('source', e.source, 'workDate', e.work_date, 'minutes', e.minutes, 'clientId', e.client_id, 'taskId', e.task_id, 'description', e.description, 'billable', e.billable)
     from timesheet_entries e where e.id = any($1::uuid[])`;

/** Reads back what was written and compares it with the resolved list: any difference cancels the whole import. */
async function verify(db: Db, batchId: string, expected: { id: string; userId: string; date: string; clientId: string | null; minutes: number; billable: boolean }[], preview: ReturnType<typeof buildPreview>): Promise<number> {
  const bad = () => new Refused(500, "time_import_verify_failed");
  const got = (await db.query(
    `select e.id, e.user_id, e.work_date::text as work_date, e.client_id, e.minutes, e.billable from time_import_rows r join timesheet_entries e on e.id = r.entry_id where r.import_id = $1`, [batchId])).rows;
  if (got.length !== expected.length) throw bad();
  const byId = new Map(got.map((g) => [g.id as string, g]));
  for (const e of expected) {
    const g = byId.get(e.id);
    if (!g || g.user_id !== e.userId || g.work_date !== e.date || g.client_id !== e.clientId || Number(g.minutes) !== e.minutes || g.billable !== e.billable) throw bad();
  }
  const items = (await db.query(
    `select b.client_id, count(*)::int as n, sum(b.quantity) as hours, sum(b.quantity * b.unit_price) as amount,
            count(*) filter (where b.status <> 'pending' or b.decided_at is null)::int as not_waiting
       from billing_items b join time_import_rows r on r.entry_id = b.source_id and r.import_id = $1 where b.source = 'time' group by b.client_id`, [batchId])).rows;
  if (items.length !== preview.toBill.clients.length) throw bad();
  const byClient = new Map(items.map((i) => [i.client_id as string, i]));
  for (const c of preview.toBill.clients) {
    const i = byClient.get(c.clientId!);
    if (!i || i.n !== c.rows || i.not_waiting || Math.abs(Number(i.hours) - c.portalHours) > 1e-6 || Math.abs(Number(i.amount) - c.amount) > 0.006) throw bad();
  }
  return items.reduce((a, i) => a + i.n, 0);
}

timeImportRoutes.post("/commit", manage, async (c) => {
  const d = await body(c, CommitInput);
  const parsed = parseFile(d.fileB64);
  if (parsed.sha256 !== d.sha256) throw new Refused(409, "time_import_changed");
  const me = auth(c).user.id;
  const batchId = randomUUID();
  const result = await inTransaction<CommitResult>(async (db) => {
    const ctx = await context(db, parsed, d.plan);
    const res = resolvePlan(parsed, d.plan, ctx);
    const preview = buildPreview(res, ctx.clients, await ratesFor(db, res));
    if (res.problems.length) throw new Refused(409, "time_import_not_ready", { problems: res.problems });
    if (!res.balanced) throw new Refused(409, "time_import_not_balanced");
    if (d.confirm.rows !== res.entries.length || Math.abs(d.confirm.portalHours - preview.toBill.portalHours) > 1e-6) {
      throw new Refused(409, "time_import_confirm_mismatch", { rows: res.entries.length, portalHours: preview.toBill.portalHours });
    }
    if (!res.entries.length) throw new Refused(409, "time_import_nothing");

    // One closed task per (client, service) of this import, written directly: no notification, automation or recurrence runs.
    const tasks = new Map<string, { id: string; title: string; client_id: string; task_type: string; day: string }>();
    const entries = res.entries.map((e) => {
      let taskId: string | null = null;
      if (e.billable) {
        const key = JSON.stringify([e.clientId, e.title, e.taskType]);
        const t = tasks.get(key) ?? tasks.set(key, { id: randomUUID(), title: e.title, client_id: e.clientId!, task_type: e.taskType, day: e.date }).get(key)!;
        if (e.date > t.day) t.day = e.date;
        taskId = t.id;
      }
      return { ...e, id: randomUUID(), taskId };
    });
    const totals = {
      entries: entries.length, billedHours: preview.toBill.portalHours, amount: preview.toBill.amount, toBill: preview.toBill.rows,
      history: preview.history, internal: preview.internal, skipped: preview.skipped.rows, aliases: res.aliases,
    };
    await db.query("insert into time_imports (id, file_name, sha256, created_by, plan, totals) values ($1,$2,$3,$4,$5::jsonb,$6::jsonb)",
      [batchId, d.fileName, parsed.sha256, me, JSON.stringify(d.plan), JSON.stringify(totals)]);
    // Created and completed on the day of the work, so old work does not count as completed this week.
    await db.query(
      `insert into tasks (id, title, client_id, task_type, status, created_by, tags, completed_at, created_at, updated_at)
       select x.id, x.title, x.client_id, x.task_type, 'done', $2, array['import'], t.at, t.at, t.at
         from jsonb_to_recordset($1::jsonb) as x(id uuid, title text, client_id uuid, task_type text, day date),
              lateral (select (x.day + time '12:00') at time zone 'America/Toronto' as at) t`, [JSON.stringify([...tasks.values()]), me]);
    await db.query(
      `insert into timesheet_entries (id, user_id, work_date, type_key, minutes, client_id, task_id, description, billable, status, source, approved_by, approved_at)
       select x.id, x."userId", x.date, 'work', x.minutes, x."clientId", x."taskId", x.description, x.billable, 'approved', 'import', $2, now()
         from jsonb_to_recordset($1::jsonb) as x(id uuid, "userId" uuid, date date, minutes int, "clientId" uuid, "taskId" uuid, description text, billable boolean)`,
      [JSON.stringify(entries), me]);
    await db.query(
      `insert into time_import_rows (import_id, row_no, fingerprint, entry_id, task_id)
       select $2, x.row, x.fingerprint, x.id, x."taskId" from jsonb_to_recordset($1::jsonb) as x(row int, fingerprint text, id uuid, "taskId" uuid)`,
      [JSON.stringify(entries), batchId]);
    await db.query(historySql("create", "after"), [entries.map((e) => e.id), me]);
    // The same billing rule as everywhere. Items of imported entries are born with a decision date: a person approves them.
    const billable = entries.filter((e) => e.billable).map((e) => e.id);
    if (billable.length) await billTimeEntries(db, { entryIds: billable });
    const billingItems = await verify(db, batchId, entries, preview);
    if (billingItems !== billable.length) throw new Refused(500, "time_import_verify_failed");
    await db.query(
      `insert into time_import_aliases (kind, name_key, target_id) select x.kind, x."nameKey", x."targetId" from jsonb_to_recordset($1::jsonb) as x(kind text, "nameKey" text, "targetId" uuid)
       on conflict (kind, name_key) do update set target_id = excluded.target_id`, [JSON.stringify(res.aliases)]);
    return { batchId, verified: true, entries: entries.length, billingItems, hoursToBill: preview.toBill.portalHours };
  });
  await audit("accounting.time_import", { userId: me, target: batchId, detail: { fileName: d.fileName, sha256: parsed.sha256, entries: result.entries, billingItems: result.billingItems, hoursToBill: result.hoursToBill } });
  return c.json(result);
});

// ------------------------------------------------------------------ History and undo
/** Entries that prevent an undo: their time was decided on or invoiced, or they were changed since the import. */
const BLOCKED_SQL = `select r.import_id, count(distinct e.id)::int as n from time_import_rows r join timesheet_entries e on e.id = r.entry_id
   left join billing_items b on b.source = 'time' and b.source_id = e.id
  where r.active and (e.updated_at <> e.created_at or b.status in ('approved', 'excluded', 'invoiced') or b.invoice_id is not null
        or exists (select 1 from invoice_line_items li where li.billing_item_id = b.id))`;

timeImportRoutes.get("/batches", manage, async (c) => {
  const r = await pool.query(
    `select i.id, i.file_name, i.created_at, u.name as by_name, i.totals, i.undone_at, coalesce(k.n, 0) as blocked
       from time_imports i left join users u on u.id = i.created_by left join (${BLOCKED_SQL} group by r.import_id) k on k.import_id = i.id
      order by i.created_at desc limit 100`);
  const out: ImportBatch[] = r.rows.map((x) => ({
    id: x.id, fileName: x.file_name, at: new Date(x.created_at).toISOString(), by: x.by_name ?? "", entries: Number(x.totals.entries), billedHours: Number(x.totals.billedHours),
    undoneAt: x.undone_at ? new Date(x.undone_at).toISOString() : null, canUndo: !x.undone_at && Number(x.blocked) === 0, blocked: Number(x.blocked),
  }));
  return c.json(out);
});

timeImportRoutes.post("/batches/:id/undo", manage, async (c) => {
  const id = c.req.param("id")!;
  if (!isUuid(id)) throw new Refused(404, "not_found");
  const me = auth(c).user.id;
  const removed = await inTransaction(async (db) => {
    const batch = (await db.query("select totals, undone_at from time_imports where id = $1 for update", [id])).rows[0];
    if (!batch) throw new Refused(404, "not_found");
    if (batch.undone_at) throw new Refused(409, "time_import_already_undone");
    const rows = (await db.query("select entry_id, task_id from time_import_rows where import_id = $1 and active", [id])).rows;
    const ids = rows.map((r) => r.entry_id as string);
    const taskIds = [...new Set(rows.map((r) => r.task_id as string | null).filter(Boolean))];
    // Lock first, so nobody approves or edits between the check and the delete.
    await db.query("select id from timesheet_entries where id = any($1::uuid[]) for update", [ids]);
    await db.query("select id from billing_items where source = 'time' and source_id = any($1::uuid[]) for update", [ids]);
    const blocked = (await db.query(`${BLOCKED_SQL} and r.import_id = $1 group by r.import_id`, [id])).rows[0]?.n ?? 0;
    if (blocked) throw new Refused(409, "time_import_undo_blocked", { blocked });
    await db.query("delete from billing_items where source = 'time' and source_id = any($1::uuid[])", [ids]);
    await db.query(historySql("delete", "before"), [ids, me]);
    const del = await db.query("delete from timesheet_entries where id = any($1::uuid[])", [ids]);
    // Only the tasks nothing was added to.
    await db.query(
      `delete from tasks t where t.id = any($1::uuid[]) and t.updated_at = t.created_at
          and not exists (select 1 from timesheet_entries e where e.task_id = t.id)
          and not exists (select 1 from task_notes n where n.task_id = t.id)
          and not exists (select 1 from task_checklist k where k.task_id = t.id)
          and not exists (select 1 from tasks s where s.parent_id = t.id or s.waits_for_id = t.id or s.merged_into_id = t.id)
          and not exists (select 1 from task_time_segments g where g.task_id = t.id)
          and not exists (select 1 from billing_items b where b.source = 'task' and b.source_id = t.id)`, [taskIds]);
    await db.query("update time_import_rows set active = false where import_id = $1", [id]);
    await db.query("update time_imports set undone_at = now(), undone_by = $2 where id = $1", [id, me]);
    // The name choices of an undone import are forgotten: a wrong one must not come back preselected.
    await db.query(
      `delete from time_import_aliases a using jsonb_to_recordset($1::jsonb) as x(kind text, "nameKey" text, "targetId" uuid)
        where a.kind = x.kind and a.name_key = x."nameKey" and a.target_id = x."targetId"`, [JSON.stringify(batch.totals.aliases ?? [])]);
    return del.rowCount ?? 0;
  });
  await audit("accounting.time_import_undo", { userId: me, target: id, detail: { removed } });
  return c.json({ removed });
});
